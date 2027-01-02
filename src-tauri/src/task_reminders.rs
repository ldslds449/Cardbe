//! Device-local reminder times of single tasks. They replace the general
//! reminder setting for a task and stay outside board content, so they are
//! never synchronized or undone. No row means the general setting applies.

use crate::models::{StoredData, Task};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::{HashMap, HashSet};

/// Tasks are not referenced by a foreign key: received snapshots rewrite task
/// rows, and undoing a deletion brings a task back. [`forget_deleted`] removes
/// what is left over.
pub fn initialize(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS cardbe_task_reminders(
            board_id INTEGER NOT NULL REFERENCES cardbe_boards(id) ON DELETE CASCADE,
            task_id INTEGER NOT NULL, minutes INTEGER NOT NULL,
            PRIMARY KEY(board_id,task_id));",
    )
}

pub fn get(connection: &Connection, board_id: i64, task_id: i64) -> rusqlite::Result<Option<u32>> {
    connection
        .query_row(
            "SELECT minutes FROM cardbe_task_reminders WHERE board_id=?1 AND task_id=?2",
            [board_id, task_id],
            |row| row.get(0),
        )
        .optional()
}

/// A task with its own reminder.
pub struct TaskReminder {
    pub task_id: i64,
    pub title: String,
    pub due_time: Option<u64>,
    pub minutes: u32,
}

/// Open tasks of a board with their own reminder, earliest due first. Tasks
/// in the done column send none.
pub fn list(connection: &Connection, board_id: i64) -> rusqlite::Result<Vec<TaskReminder>> {
    connection
        .prepare(
            "SELECT t.id,json_extract(t.payload,'$.title'),json_extract(t.payload,'$.due_time') AS due,r.minutes
             FROM cardbe_task_reminders r
             JOIN cardbe_tasks t ON t.board_id=r.board_id AND t.id=r.task_id
             JOIN cardbe_columns c ON c.board_id=t.board_id AND c.id=t.column_id
             WHERE r.board_id=?1 AND c.done=0
             ORDER BY due IS NULL,due,t.id",
        )?
        .query_map([board_id], |row| {
            Ok(TaskReminder {
                task_id: row.get(0)?,
                title: row.get(1)?,
                due_time: row
                    .get::<_, Option<i64>>(2)?
                    .and_then(|due| u64::try_from(due).ok()),
                minutes: row.get(3)?,
            })
        })?
        .collect()
}

/// Whether an unarchived task has a due time; `None` when the board lacks it.
pub fn has_due_time(
    connection: &Connection,
    board_id: i64,
    task_id: i64,
) -> rusqlite::Result<Option<bool>> {
    connection
        .query_row(
            "SELECT json_extract(payload,'$.due_time') IS NOT NULL
             FROM cardbe_tasks WHERE board_id=?1 AND id=?2",
            [board_id, task_id],
            |row| row.get(0),
        )
        .optional()
}

/// Saves the reminder of a task, or returns it to the general setting with
/// `None`. Returns whether the board has the task.
pub fn set(
    connection: &Connection,
    board_id: i64,
    task_id: i64,
    minutes: Option<u32>,
) -> rusqlite::Result<bool> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM cardbe_tasks WHERE board_id=?1 AND id=?2)",
        [board_id, task_id],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(false);
    }
    match minutes {
        Some(minutes) => connection.execute(
            "INSERT INTO cardbe_task_reminders(board_id,task_id,minutes) VALUES(?1,?2,?3)
             ON CONFLICT(board_id,task_id) DO UPDATE SET minutes=excluded.minutes",
            params![board_id, task_id, minutes],
        )?,
        None => connection.execute(
            "DELETE FROM cardbe_task_reminders WHERE board_id=?1 AND task_id=?2",
            [board_id, task_id],
        )?,
    };
    Ok(true)
}

/// Keeps the reminder of a task that moved to another board under a new ID.
pub fn transfer(
    tx: &Transaction<'_>,
    (source_board, source_task): (i64, i64),
    (target_board, target_task): (i64, i64),
) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE OR REPLACE cardbe_task_reminders SET board_id=?3,task_id=?4
         WHERE board_id=?1 AND task_id=?2",
        [source_board, source_task, target_board, target_task],
    )?;
    Ok(())
}

/// Forgets every reminder of a board whose tasks were replaced by an import.
pub fn reset(tx: &Transaction<'_>, board_id: i64) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM cardbe_task_reminders WHERE board_id=?1",
        [board_id],
    )?;
    Ok(())
}

/// Forgets reminders of deleted tasks. Only for startup, when no undo history
/// can restore a task.
pub fn forget_deleted(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute(
        "DELETE FROM cardbe_task_reminders AS r
         WHERE NOT EXISTS(SELECT 1 FROM cardbe_tasks t
                          WHERE t.board_id=r.board_id AND t.id=r.task_id)
           AND NOT EXISTS(SELECT 1 FROM cardbe_archives a
                          WHERE a.board_id=r.board_id AND a.task_id=r.task_id)",
        [],
    )?;
    Ok(())
}

/// Gives the next occurrences created between `before` and `after` the
/// reminders of the recurring tasks they continue. Comparing contents covers
/// every kind of write, including occurrences received from other members.
pub fn follow_recurrences(
    tx: &Transaction<'_>,
    board_id: i64,
    before: &StoredData,
    after: &StoredData,
) -> rusqlite::Result<()> {
    let reminders = tx
        .prepare_cached("SELECT task_id,minutes FROM cardbe_task_reminders WHERE board_id=?1")?
        .query_map([board_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<HashMap<i64, u32>>>()?;
    if reminders.is_empty() {
        return Ok(());
    }
    let placed: HashMap<i64, Option<u128>> = tasks(before)
        .map(|task| (task.id, task.completed_at))
        .collect();
    let archived: HashSet<i64> = before
        .archives
        .iter()
        .map(|archive| archive.task.id)
        .collect();
    // Only tasks completed by this write continue now. An older one must not
    // bring back a reminder the user cleared from its next occurrence.
    let completed: Vec<(u128, &Task)> = tasks(after)
        .filter(|task| placed.get(&task.id) != Some(&task.completed_at))
        .filter_map(|task| Some((task.completed_at?, task)))
        .chain(
            after
                .archives
                .iter()
                .filter(|archive| !archived.contains(&archive.task.id))
                .map(|archive| (archive.time, &archive.task)),
        )
        .filter(|(_, task)| task.recurrence.is_some() && reminders.contains_key(&task.id))
        .collect();
    let created =
        tasks(after).filter(|task| !placed.contains_key(&task.id) && !archived.contains(&task.id));
    for next in created {
        let source = completed
            .iter()
            .find(|(time, task)| next.created_time == *time && continues(next, task));
        if let Some((_, source)) = source {
            tx.execute(
                "INSERT INTO cardbe_task_reminders(board_id,task_id,minutes) VALUES(?1,?2,?3)
                 ON CONFLICT(board_id,task_id) DO NOTHING",
                params![board_id, next.id, reminders[&source.id]],
            )?;
        }
    }
    Ok(())
}

fn tasks(data: &StoredData) -> impl Iterator<Item = &Task> {
    data.columns.iter().flat_map(|column| &column.tasks)
}

/// Whether `next` is `task` apart from what `next_recurring_task` changes.
fn continues(next: &Task, task: &Task) -> bool {
    next.id != task.id
        && next.due_time > task.due_time
        && next.recurrence == task.recurrence
        && next.title == task.title
        && next.description == task.description
        && next.color == task.color
        && next.labels == task.labels
        && next.priority == task.priority
}
