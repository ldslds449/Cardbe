//! Registry operations. Reads use one read-only SQLite snapshot per call,
//! outside the application lock; writes go through `board_write::commit`.
use super::{
    board_write::{self, commit, commit_then},
    columns,
    dto::{self, present},
    idempotency::{self, Recorded},
    tasks, Access, Grants, Operation, OperationContext, OperationHost,
};
use crate::{
    board_mutations as mutation,
    commands::archive::{archive_task_in, unarchive_task_in},
    commands::boards::board_name,
    commands::daily_plan,
    commands::notifications::REMINDER_MINUTES,
    commands::task_explorer::MAX_LABEL_FILTERS,
    completion,
    errors::DomainError,
    models::{self, StoredData},
    plugins::board::Reader,
    state::lock_app,
    storage::{Database, TaskExplorerQuery},
    task_reminders,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::PathBuf};

fn database_path(host: &dyn OperationHost) -> Result<PathBuf, DomainError> {
    Ok(lock_app(host.app_data()?)?.database.path().to_path_buf())
}

fn reader(host: &dyn OperationHost, board_id: i64) -> Result<Reader, DomainError> {
    Reader::open(database_path(host)?, board_id)
}

fn now() -> u128 {
    crate::plugins::types::now() as u128
}

fn active_task(data: &StoredData, board_id: i64, task_id: i64) -> Result<dto::Task, DomainError> {
    let (column, index) = mutation::task_position(data, task_id)?;
    dto::Task::new(
        board_id,
        Some(data.columns[column].id),
        false,
        data.columns[column].tasks[index].clone(),
    )
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct NoInput {}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct BoardInput {
    pub board_id: i64,
}

pub(super) fn visible_board(board: models::Board, grants: &Grants) -> dto::Board {
    dto::Board {
        writable: match board.shared_role {
            models::BoardRole::Viewer => false,
            role => {
                grants.allows(board.id, Access::Tasks)
                    || grants.allows(board.id, Access::Columns)
                    || (role == models::BoardRole::Owner && grants.allows(board.id, Access::Boards))
            }
        },
        id: board.id,
        name: board.name,
        task_count: board.task_count,
        role: board.shared_role.into(),
        is_shared: board.is_shared,
    }
}

fn find_board(database: &Database, board_id: i64) -> Result<models::Board, DomainError> {
    database
        .boards()
        .map_err(DomainError::repository)?
        .into_iter()
        .find(|board| board.id == board_id)
        .ok_or(DomainError::BoardNotFound)
}

/// Like the app's own names, trimmed and not empty; bounded like column names.
fn valid_board_name(name: String) -> Result<String, DomainError> {
    let name = board_name(name)?;
    if name.len() > 4096 {
        return Err(DomainError::InvalidArgument);
    }
    Ok(name)
}

pub struct ListBoards;
impl Operation for ListBoards {
    const NAME: &'static str = "board.list";
    const DESCRIPTION: &'static str =
        "List the Cardbe boards this client may access, with the device's role on each.";
    const ACCESS: Access = Access::Read;
    type Input = NoInput;
    type Output = dto::BoardList;
    fn board(_: &NoInput) -> Option<i64> {
        None
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        _: NoInput,
    ) -> Result<dto::BoardList, DomainError> {
        let database =
            Database::open_search_reader(database_path(host)?).map_err(DomainError::repository)?;
        let all = database.boards().map_err(DomainError::repository)?;
        let total = all.len();
        let boards: Vec<_> = all
            .into_iter()
            .filter(|board| context.grants.allows(board.id, Access::Read))
            .map(|board| visible_board(board, &context.grants))
            .collect();
        Ok(dto::BoardList {
            hidden_board_count: total - boards.len(),
            boards,
        })
    }
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateBoardInput {
    pub name: String,
    /// Retrying with the same key and arguments returns the board the first
    /// call created instead of creating another. Keys (1 to 128 bytes) are
    /// remembered for a day while Cardbe runs; other arguments with a used
    /// key are rejected.
    #[serde(default, skip_serializing)]
    pub idempotency_key: Option<String>,
}

pub struct CreateBoard;
impl Operation for CreateBoard {
    const NAME: &'static str = "board.create";
    const DESCRIPTION: &'static str = "Create an empty board at the end of the board list, without opening it. Add columns with column_create before adding tasks.";
    const ACCESS: Access = Access::Boards;
    const ALL_BOARDS: bool = true;
    type Input = CreateBoardInput;
    type Output = dto::BoardResult;
    /// The board does not exist yet; `ALL_BOARDS` covers it once created.
    fn board(_: &CreateBoardInput) -> Option<i64> {
        None
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        mut input: CreateBoardInput,
    ) -> Result<dto::BoardResult, DomainError> {
        let Some(key) = input.idempotency_key.take() else {
            return create_board(host, context, input).map(|(result, _)| result);
        };
        let fingerprint = idempotency::fingerprint(&input)?;
        match host
            .creations()?
            .once(&context.caller, Self::NAME, &key, 0, fingerprint, || {
                create_board(host, context, input)
            })? {
            Recorded::New(result) => Ok(result),
            Recorded::Existing { id, .. } => {
                let database = Database::open_search_reader(database_path(host)?)
                    .map_err(DomainError::repository)?;
                Ok(dto::BoardResult {
                    board: visible_board(find_board(&database, id)?, &context.grants),
                })
            }
        }
    }
}

fn create_board(
    host: &dyn OperationHost,
    context: &OperationContext,
    input: CreateBoardInput,
) -> Result<(dto::BoardResult, i64), DomainError> {
    let name = valid_board_name(input.name)?;
    let board = {
        let mut guard = lock_app(host.app_data()?)?;
        let board = guard
            .database
            .create_board(&name)
            .map_err(DomainError::repository)?;
        guard.boards.push(board.clone());
        board
    };
    let id = board.id;
    host.board_list_changed(id);
    Ok((
        dto::BoardResult {
            board: visible_board(board, &context.grants),
        },
        id,
    ))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RenameBoardInput {
    pub board_id: i64,
    pub name: String,
}

pub struct RenameBoard;
impl Operation for RenameBoard {
    const NAME: &'static str = "board.rename";
    const DESCRIPTION: &'static str =
        "Rename a board. Only boards this device owns (role owner) can be renamed.";
    const ACCESS: Access = Access::Boards;
    type Input = RenameBoardInput;
    type Output = dto::BoardResult;
    fn board(input: &RenameBoardInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        input: RenameBoardInput,
    ) -> Result<dto::BoardResult, DomainError> {
        let name = valid_board_name(input.name)?;
        let (board, changed) = {
            let mut guard = lock_app(host.app_data()?)?;
            let board = find_board(&guard.database, input.board_id)?;
            if board.shared_role != models::BoardRole::Owner {
                return Err(DomainError::PermissionDenied);
            }
            if board.name == name {
                (board, false)
            } else {
                guard
                    .database
                    .rename_board(input.board_id, &name)
                    .map_err(DomainError::repository)?;
                board_write::refresh_boards(&mut guard);
                (find_board(&guard.database, input.board_id)?, true)
            }
        };
        if changed {
            host.board_list_changed(input.board_id);
        }
        Ok(dto::BoardResult {
            board: visible_board(board, &context.grants),
        })
    }
}

pub struct ListColumns;
impl Operation for ListColumns {
    const NAME: &'static str = "column.list";
    const DESCRIPTION: &'static str = "List a board's columns in display order.";
    const ACCESS: Access = Access::Read;
    type Input = BoardInput;
    type Output = dto::ColumnList;
    fn board(input: &BoardInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: BoardInput,
    ) -> Result<dto::ColumnList, DomainError> {
        let reader = reader(host, input.board_id)?;
        let done_column = reader.done_column()?;
        let columns = reader
            .list_columns()?
            .into_iter()
            .map(|column| dto::Column::from_info(column, done_column))
            .collect();
        Ok(dto::ColumnList { columns })
    }
}

pub struct ListLabels;
impl Operation for ListLabels {
    const NAME: &'static str = "label.list";
    const DESCRIPTION: &'static str = "List the labels used by a board's active tasks, most recently used first. Check it before labeling a task, to reuse existing labels.";
    const ACCESS: Access = Access::Read;
    type Input = BoardInput;
    type Output = dto::LabelList;
    fn board(input: &BoardInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: BoardInput,
    ) -> Result<dto::LabelList, DomainError> {
        let labels = reader(host, input.board_id)?
            .list_labels()?
            .into_iter()
            .map(|(name, task_count)| dto::Label { name, task_count })
            .collect();
        Ok(dto::LabelList { labels })
    }
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateColumnInput {
    pub board_id: i64,
    pub name: String,
    #[serde(default)]
    pub color: String,
    /// Insert before this column; omitted appends at the end.
    #[serde(default)]
    pub before_column_id: Option<i64>,
    /// Retrying with the same key and arguments returns the column the first
    /// call created instead of creating another. Keys (1 to 128 bytes) are
    /// remembered for a day while Cardbe runs; other arguments with a used
    /// key are rejected.
    #[serde(default, skip_serializing)]
    pub idempotency_key: Option<String>,
}

pub struct CreateColumn;
impl Operation for CreateColumn {
    const NAME: &'static str = "column.create";
    const DESCRIPTION: &'static str =
        "Create a manually ordered column, at the end or before another column.";
    const ACCESS: Access = Access::Columns;
    type Input = CreateColumnInput;
    type Output = dto::ColumnResult;
    fn board(input: &CreateColumnInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        mut input: CreateColumnInput,
    ) -> Result<dto::ColumnResult, DomainError> {
        let Some(key) = input.idempotency_key.take() else {
            return create_column(host, input).map(|(result, _)| result);
        };
        let fingerprint = idempotency::fingerprint(&input)?;
        let board_id = input.board_id;
        match host.creations()?.once(
            &context.caller,
            Self::NAME,
            &key,
            board_id,
            fingerprint,
            || create_column(host, input),
        )? {
            Recorded::New(result) => Ok(result),
            // The column may have been changed or deleted since.
            Recorded::Existing { board_id, id } => {
                let reader = reader(host, board_id)?;
                let done_column = reader.done_column()?;
                Ok(dto::ColumnResult {
                    column: dto::Column::from_info(reader.get_column(id)?, done_column),
                })
            }
        }
    }
}

fn create_column(
    host: &dyn OperationHost,
    input: CreateColumnInput,
) -> Result<(dto::ColumnResult, i64), DomainError> {
    commit(host, input.board_id, |data| {
        let id = columns::create_column(data, input.name.trim().to_owned(), input.color)?;
        mutation::move_column(data, id, input.before_column_id)?;
        let column = &data.columns[mutation::column_index(data, id)?];
        Ok((
            dto::ColumnResult {
                column: dto::Column::new(column, data.done_column_id()),
            },
            id,
        ))
    })
}

/// Omitted fields keep their values.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateColumnInput {
    pub board_id: i64,
    pub column_id: i64,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    /// `true` makes this the board's only done column, so tasks in it are
    /// completed; `false` leaves the board without one if it was.
    #[serde(default)]
    pub done: Option<bool>,
    /// Replaces the display order: at most three distinct fields, most
    /// significant first. `[]` shows tasks in their manual order.
    #[serde(default)]
    pub sort_rules: Option<Vec<dto::SortRule>>,
}

pub struct UpdateColumn;
impl Operation for UpdateColumn {
    const NAME: &'static str = "column.update";
    const DESCRIPTION: &'static str =
        "Rename, recolor, or re-sort a column, or make it the board's done column.";
    const ACCESS: Access = Access::Columns;
    type Input = UpdateColumnInput;
    type Output = dto::ColumnResult;
    fn board(input: &UpdateColumnInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: UpdateColumnInput,
    ) -> Result<dto::ColumnResult, DomainError> {
        commit(host, input.board_id, |data| {
            let current = &data.columns[mutation::column_index(data, input.column_id)?];
            let name = input
                .name
                .map_or_else(|| current.name.clone(), |name| name.trim().to_owned());
            let color = input.color.unwrap_or_else(|| current.color.clone());
            let index = columns::update_column(data, input.column_id, name, color)?;
            if let Some(rules) = input.sort_rules {
                let rules: Vec<models::SortRule> = rules.into_iter().map(Into::into).collect();
                if !models::valid_sort_rules(&rules) {
                    return Err(DomainError::InvalidArgument);
                }
                data.columns[index].set_sort_rules(rules);
            }
            match input.done {
                Some(true) => completion::set_done_column(data, Some(input.column_id))?,
                Some(false) if data.done_column_id() == Some(input.column_id) => {
                    completion::set_done_column(data, None)?
                }
                _ => {}
            }
            Ok(dto::ColumnResult {
                column: dto::Column::new(&data.columns[index], data.done_column_id()),
            })
        })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MoveColumnInput {
    pub board_id: i64,
    pub column_id: i64,
    /// Move before this column; omitted moves to the end.
    #[serde(default)]
    pub before_column_id: Option<i64>,
}

pub struct MoveColumn;
impl Operation for MoveColumn {
    const NAME: &'static str = "column.move";
    const DESCRIPTION: &'static str =
        "Move a column before another column or to the end; returns the new order.";
    const ACCESS: Access = Access::Columns;
    type Input = MoveColumnInput;
    type Output = dto::ColumnList;
    fn board(input: &MoveColumnInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: MoveColumnInput,
    ) -> Result<dto::ColumnList, DomainError> {
        commit(host, input.board_id, |data| {
            columns::move_column(data, input.column_id, input.before_column_id)?;
            let done_column = data.done_column_id();
            Ok(dto::ColumnList {
                columns: data
                    .columns
                    .iter()
                    .map(|column| dto::Column::new(column, done_column))
                    .collect(),
            })
        })
    }
}

fn default_limit() -> u32 {
    50
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListTasksInput {
    pub board_id: i64,
    /// Matches titles, descriptions, labels and checklist text; empty lists all.
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub column_id: Option<i64>,
    #[serde(default)]
    pub status: dto::TaskStatus,
    #[serde(default)]
    pub offset: u32,
    /// 1 to 100.
    #[serde(default = "default_limit")]
    pub limit: u32,
}

pub struct ListTasks;
impl Operation for ListTasks {
    const NAME: &'static str = "task.list";
    const DESCRIPTION: &'static str =
        "Search or page through one board's tasks; task.search filters across boards.";
    const ACCESS: Access = Access::Read;
    type Input = ListTasksInput;
    type Output = dto::TaskPage;
    fn board(input: &ListTasksInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: ListTasksInput,
    ) -> Result<dto::TaskPage, DomainError> {
        let filter = TaskExplorerQuery {
            query: input.query,
            column_id: input.column_id,
            status: input.status.as_filter().into(),
            ..TaskExplorerQuery::default()
        };
        let (tasks, has_more) =
            reader(host, input.board_id)?.list_task_page(filter, input.offset, input.limit)?;
        Ok(dto::TaskPage {
            tasks: tasks
                .into_iter()
                .map(dto::Task::try_from)
                .collect::<Result<_, _>>()?,
            offset: input.offset,
            limit: input.limit,
            // Offsets are u32, so a page beyond them cannot be requested.
            next_offset: has_more
                .then(|| input.offset.checked_add(input.limit))
                .flatten(),
        })
    }
}

fn default_completion() -> Vec<dto::Completion> {
    vec![dto::Completion::Open, dto::Completion::Done]
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchTasksInput {
    /// Boards to search; omitted searches every board this client may read.
    #[serde(default)]
    pub board_ids: Option<Vec<i64>>,
    /// Matches titles, descriptions, labels and checklist text; empty lists all.
    #[serde(default)]
    pub query: String,
    /// Defaults to open and done tasks; add `archived` to include archived ones.
    #[serde(default = "default_completion")]
    pub completion: Vec<dto::Completion>,
    /// Active tasks past their due time only.
    #[serde(default)]
    pub overdue: bool,
    /// Omitted or empty keeps every priority.
    #[serde(default)]
    pub priorities: Vec<dto::PriorityFilter>,
    /// Tasks with any of these labels, at most 100; empty keeps all.
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub waiting: Option<dto::WaitingFilter>,
    /// `true` keeps only recurring tasks, `false` only the others.
    #[serde(default)]
    pub recurring: Option<bool>,
    /// `true` keeps tasks with a due time, `false` those without.
    #[serde(default)]
    pub has_due: Option<bool>,
    /// Unix epoch milliseconds; tasks due at or after this time.
    #[serde(default)]
    pub due_from: Option<u64>,
    /// Unix epoch milliseconds; tasks due before this time.
    #[serde(default)]
    pub due_before: Option<u64>,
    #[serde(default)]
    pub sort: dto::TaskSort,
    #[serde(default)]
    pub offset: u32,
    /// 1 to 100.
    #[serde(default = "default_limit")]
    pub limit: u32,
}

pub struct SearchTasks;
impl Operation for SearchTasks {
    const NAME: &'static str = "task.search";
    const DESCRIPTION: &'static str = "Search tasks across boards by text, completion, priority, labels, waiting, recurrence and due time.";
    const ACCESS: Access = Access::Read;
    type Input = SearchTasksInput;
    type Output = dto::TaskPage;
    fn board(_: &SearchTasksInput) -> Option<i64> {
        None
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        input: SearchTasksInput,
    ) -> Result<dto::TaskPage, DomainError> {
        let due_time = |time: Option<u64>| {
            time.map(i64::try_from)
                .transpose()
                .map_err(|_| DomainError::InvalidArgument)
        };
        if !(1..=100).contains(&input.limit)
            || input.query.len() > 4096
            || input.completion.is_empty()
            || input.labels.len() > MAX_LABEL_FILTERS
        {
            return Err(DomainError::InvalidArgument);
        }
        let database =
            Database::open_search_reader(database_path(host)?).map_err(DomainError::repository)?;
        let existing: Vec<i64> = database
            .boards()
            .map_err(DomainError::repository)?
            .into_iter()
            .map(|board| board.id)
            .collect();
        let board_ids = match input.board_ids {
            None => existing
                .into_iter()
                .filter(|&id| context.grants.allows(id, Access::Read))
                .collect(),
            Some(mut ids) => {
                for &id in &ids {
                    if !context.grants.allows(id, Access::Read) {
                        return Err(DomainError::PermissionDenied);
                    }
                    if !existing.contains(&id) {
                        return Err(DomainError::BoardNotFound);
                    }
                }
                ids.sort_unstable();
                ids.dedup();
                ids
            }
        };
        let list = |values: Vec<&'static str>| {
            (!values.is_empty()).then(|| values.into_iter().map(String::from).collect())
        };
        let filter = TaskExplorerQuery {
            query: input.query,
            board_ids: Some(board_ids),
            status: if input.overdue { "overdue" } else { "all" }.into(),
            sort: input.sort.as_filter().into(),
            due: match input.has_due {
                None => "all",
                Some(true) => "due",
                Some(false) => "none",
            }
            .into(),
            due_start: due_time(input.due_from)?,
            due_end: due_time(input.due_before)?,
            now: crate::plugins::types::now(),
            priorities: list(input.priorities.iter().map(|p| p.as_filter()).collect()),
            completion: list(input.completion.iter().map(|c| c.as_filter()).collect()),
            labels: (!input.labels.is_empty()).then_some(input.labels),
            waiting: input.waiting.map(|waiting| waiting.as_filter().into()),
            recurring: input.recurring,
            ..TaskExplorerQuery::default()
        };
        let limit = input.limit as usize;
        // One extra row tells whether another page follows.
        let rows = database
            .list_all_task_page(&filter, input.offset.into(), limit + 1)
            .map_err(DomainError::repository)?;
        let has_more = rows.len() > limit;
        let mut tasks = Vec::with_capacity(limit);
        for row in rows.into_iter().take(limit) {
            let archived = row.archived_at.is_some();
            let task = if archived {
                database.load_archive_task(row.board_id, row.task.id)
            } else {
                database.load_task(row.board_id, row.task.id)
            }
            .map_err(DomainError::repository)?;
            // The search reads its own snapshot; a task changed since is
            // skipped rather than failing the page.
            if let Some(task) = task {
                tasks.push(dto::Task::new(row.board_id, row.column_id, archived, task)?);
            }
        }
        Ok(dto::TaskPage {
            tasks,
            offset: input.offset,
            limit: input.limit,
            next_offset: has_more
                .then(|| input.offset.checked_add(input.limit))
                .flatten(),
        })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GetTaskInput {
    pub board_id: i64,
    pub task_id: i64,
    /// Look the task up among archived tasks.
    #[serde(default)]
    pub archived: bool,
}

pub struct GetTask;
impl Operation for GetTask {
    const NAME: &'static str = "task.get";
    const DESCRIPTION: &'static str = "Get one task, including its description and checklist.";
    const ACCESS: Access = Access::Read;
    type Input = GetTaskInput;
    type Output = dto::TaskResult;
    fn board(input: &GetTaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: GetTaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        let task = reader(host, input.board_id)?.get_task(input.task_id, input.archived)?;
        Ok(dto::TaskResult {
            task: task.try_into()?,
        })
    }
}

/// Defines an input with every field a new task can have, plus its own, as
/// `serde(flatten)` cannot reject unknown fields.
macro_rules! new_task_input {
    ($(#[$meta:meta])* pub struct $name:ident { $($own:tt)* }) => {
        $(#[$meta])*
        #[derive(Deserialize, Serialize, JsonSchema)]
        #[serde(deny_unknown_fields)]
        pub struct $name {
            $($own)*
            pub title: String,
            /// Markdown.
            #[serde(default)]
            pub description: String,
            #[serde(default)]
            pub color: String,
            #[serde(default)]
            pub pinned: bool,
            #[serde(default)]
            pub labels: Vec<String>,
            #[serde(default)]
            pub items: Vec<dto::TaskItemInput>,
            /// Unix epoch milliseconds.
            #[serde(default)]
            pub start_time: Option<u64>,
            /// Unix epoch milliseconds; local midnight means the whole day.
            #[serde(default)]
            pub due_time: Option<u64>,
            #[serde(default)]
            pub start_at_midnight: bool,
            #[serde(default)]
            pub due_at_midnight: bool,
            #[serde(default)]
            pub recurrence: Option<dto::Recurrence>,
            #[serde(default)]
            pub priority: Option<dto::TaskPriority>,
            /// Active tasks of the same board to wait on, at most 50.
            #[serde(default)]
            pub blocked_by: Vec<i64>,
        }

        impl $name {
            fn into_task(self) -> models::Task {
                models::Task {
                    title: self.title,
                    description: self.description,
                    color: self.color,
                    pinned: self.pinned,
                    labels: self.labels,
                    items: dto::items(self.items),
                    start_time: self.start_time.map_or(0, u128::from),
                    due_time: self.due_time.map(u128::from),
                    start_at_midnight: self.start_at_midnight,
                    due_at_midnight: self.due_at_midnight,
                    recurrence: self.recurrence.map(models::Recurrence::from),
                    priority: self.priority.map(models::TaskPriority::from),
                    blocked_by: self.blocked_by,
                    ..models::Task::default()
                }
            }
        }
    };
}

new_task_input! {
    pub struct CreateTaskInput {
        pub board_id: i64,
        pub column_id: i64,
        /// Retrying with the same key and arguments returns the task the first
        /// call created instead of creating another. Keys (1 to 128 bytes) are
        /// remembered for a day while Cardbe runs; other arguments with a used
        /// key are rejected.
        #[serde(default, skip_serializing)]
        pub idempotency_key: Option<String>,
    }
}

new_task_input! {
    pub struct BatchNewTask {
        pub column_id: i64,
        /// Other tasks of this batch to wait on, as zero-based positions in
        /// `tasks`, together with `blocked_by`.
        #[serde(default)]
        pub blocked_by_indexes: Vec<usize>,
    }
}

pub struct CreateTask;
impl Operation for CreateTask {
    const NAME: &'static str = "task.create";
    const DESCRIPTION: &'static str = "Create a task at the end of a column.";
    const ACCESS: Access = Access::Tasks;
    type Input = CreateTaskInput;
    type Output = dto::TaskResult;
    fn board(input: &CreateTaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        mut input: CreateTaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        let Some(key) = input.idempotency_key.take() else {
            return create_task(host, input).map(|(result, _)| result);
        };
        let fingerprint = idempotency::fingerprint(&input)?;
        let board_id = input.board_id;
        match host.creations()?.once(
            &context.caller,
            Self::NAME,
            &key,
            board_id,
            fingerprint,
            || create_task(host, input),
        )? {
            Recorded::New(result) => Ok(result),
            // The task may have been archived since.
            Recorded::Existing { board_id, id } => {
                let reader = reader(host, board_id)?;
                let task = match reader.get_task(id, false) {
                    Err(DomainError::TaskNotFound) => reader.get_task(id, true)?,
                    task => task?,
                };
                Ok(dto::TaskResult {
                    task: task.try_into()?,
                })
            }
        }
    }
}

fn create_task(
    host: &dyn OperationHost,
    input: CreateTaskInput,
) -> Result<(dto::TaskResult, i64), DomainError> {
    let (board_id, column_id) = (input.board_id, input.column_id);
    let task = input.into_task();
    commit_then(
        host,
        board_id,
        |data| tasks::create_task(data, column_id, task, now()),
        |data, id| {
            Ok((
                dto::TaskResult {
                    task: active_task(data, board_id, id)?,
                },
                id,
            ))
        },
    )
}

/// Defines an input with every editable task field, plus its own.
macro_rules! task_changes_input {
    ($(#[$meta:meta])* pub struct $name:ident { $($own:tt)* }) => {
        $(#[$meta])*
        /// Omitted fields keep their values; `null` clears an optional field.
        #[derive(Deserialize, JsonSchema)]
        #[serde(deny_unknown_fields)]
        pub struct $name {
            $($own)*
            #[serde(default)]
            pub title: Option<String>,
            #[serde(default)]
            pub description: Option<String>,
            #[serde(default)]
            pub color: Option<String>,
            #[serde(default)]
            pub pinned: Option<bool>,
            #[serde(default)]
            pub labels: Option<Vec<String>>,
            /// Replaces the whole checklist; keep `id` to preserve an existing item.
            #[serde(default)]
            pub items: Option<Vec<dto::TaskItemInput>>,
            #[serde(default, deserialize_with = "present")]
            pub start_time: Option<Option<u64>>,
            #[serde(default, deserialize_with = "present")]
            pub due_time: Option<Option<u64>>,
            #[serde(default)]
            pub start_at_midnight: Option<bool>,
            #[serde(default)]
            pub due_at_midnight: Option<bool>,
            #[serde(default, deserialize_with = "present")]
            pub recurrence: Option<Option<dto::Recurrence>>,
            #[serde(default, deserialize_with = "present")]
            pub priority: Option<Option<dto::TaskPriority>>,
            /// Replaces the tasks this one waits on: active tasks of the same board,
            /// at most 50, never one that already waits on this task.
            #[serde(default)]
            pub blocked_by: Option<Vec<i64>>,
        }

        impl $name {
            fn apply(self, task: &mut models::Task) {
                if let Some(title) = self.title {
                    task.title = title;
                }
                if let Some(description) = self.description {
                    task.description = description;
                }
                if let Some(color) = self.color {
                    task.color = color;
                }
                if let Some(pinned) = self.pinned {
                    task.pinned = pinned;
                }
                if let Some(labels) = self.labels {
                    task.labels = labels;
                }
                if let Some(items) = self.items {
                    task.items = dto::items(items);
                }
                if let Some(start_time) = self.start_time {
                    task.start_time = start_time.map_or(0, u128::from);
                }
                if let Some(due_time) = self.due_time {
                    task.due_time = due_time.map(u128::from);
                }
                if let Some(flag) = self.start_at_midnight {
                    task.start_at_midnight = flag;
                }
                if let Some(flag) = self.due_at_midnight {
                    task.due_at_midnight = flag;
                }
                if let Some(recurrence) = self.recurrence {
                    task.recurrence = recurrence.map(models::Recurrence::from);
                }
                if let Some(priority) = self.priority {
                    task.priority = priority.map(models::TaskPriority::from);
                }
                if let Some(blocked_by) = self.blocked_by {
                    task.blocked_by = blocked_by;
                }
            }
        }
    };
}

task_changes_input! {
    pub struct UpdateTaskInput {
        pub board_id: i64,
        pub task_id: i64,
    }
}

task_changes_input! {
    pub struct BatchTaskChanges {
        pub task_id: i64,
    }
}

/// An active task as callers see it, ready for `tasks::update_task`.
fn editable_task(data: &StoredData, task_id: i64) -> Result<models::Task, DomainError> {
    let (column, index) = mutation::task_position(data, task_id)?;
    let mut task = data.columns[column].tasks[index].clone();
    // Callers see a legacy creation time as no start; the update keeps it.
    task.start_time = tasks::external_times(&task).0;
    task.created_time = 0;
    Ok(task)
}

pub struct UpdateTask;
impl Operation for UpdateTask {
    const NAME: &'static str = "task.update";
    const DESCRIPTION: &'static str = "Change fields of an active task.";
    const ACCESS: Access = Access::Tasks;
    type Input = UpdateTaskInput;
    type Output = dto::TaskResult;
    fn board(input: &UpdateTaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: UpdateTaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        let board_id = input.board_id;
        commit(host, board_id, |data| {
            let task_id = input.task_id;
            let mut task = editable_task(data, task_id)?;
            input.apply(&mut task);
            tasks::update_task(data, task_id, task)?;
            active_task(data, board_id, task_id)
        })
        .map(|task| dto::TaskResult { task })
    }
}

/// Tasks in one batch call, which succeeds or fails as a whole.
const MAX_BATCH_TASKS: usize = 50;

fn valid_batch<T>(tasks: &[T]) -> Result<(), DomainError> {
    if tasks.is_empty() || tasks.len() > MAX_BATCH_TASKS {
        return Err(DomainError::InvalidArgument);
    }
    Ok(())
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct BatchCreateTasksInput {
    pub board_id: i64,
    /// 1 to 50 tasks, added to the end of their columns in this order.
    pub tasks: Vec<BatchNewTask>,
    /// Retrying with the same key and arguments returns the IDs of the tasks
    /// the first call created instead of creating more; see task_create.
    #[serde(default, skip_serializing)]
    pub idempotency_key: Option<String>,
}

pub struct BatchCreateTasks;
impl Operation for BatchCreateTasks {
    const NAME: &'static str = "task.batch_create";
    const DESCRIPTION: &'static str = "Create up to 50 tasks on one board at once, for example a whole project; blocked_by_indexes lets them wait on each other. Returns their IDs in order. If any task is invalid none are created, and the error's index is its zero-based position in tasks.";
    const ACCESS: Access = Access::Tasks;
    type Input = BatchCreateTasksInput;
    type Output = dto::TaskIds;
    fn board(input: &BatchCreateTasksInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        mut input: BatchCreateTasksInput,
    ) -> Result<dto::TaskIds, DomainError> {
        valid_batch(&input.tasks)?;
        let Some(key) = input.idempotency_key.take() else {
            return create_tasks(host, input).map(|task_ids| dto::TaskIds { task_ids });
        };
        let fingerprint = idempotency::fingerprint(&input)?;
        let task_ids = match host.creations()?.once_batch(
            &context.caller,
            Self::NAME,
            &key,
            input.board_id,
            fingerprint,
            || create_tasks(host, input).map(|ids| (ids.clone(), ids)),
        )? {
            Recorded::New(ids) | Recorded::Existing { id: ids, .. } => ids,
        };
        Ok(dto::TaskIds { task_ids })
    }
}

fn create_tasks(
    host: &dyn OperationHost,
    input: BatchCreateTasksInput,
) -> Result<Vec<i64>, DomainError> {
    let now = now();
    commit(host, input.board_id, |data| {
        let mut waits = Vec::with_capacity(input.tasks.len());
        let ids = tasks::each(input.tasks, |_, mut task| {
            waits.push(std::mem::take(&mut task.blocked_by_indexes));
            tasks::create_task(data, task.column_id, task.into_task(), now)
        })?;
        // Tasks may wait on later ones, so link them once all exist.
        tasks::each(waits, |index, indexes| {
            if indexes.is_empty() {
                return Ok(());
            }
            let (column, position) = mutation::task_position(data, ids[index])?;
            let mut blocked_by = data.columns[column].tasks[position].blocked_by.clone();
            for other in indexes {
                blocked_by.push(*ids.get(other).ok_or(DomainError::InvalidArgument)?);
            }
            mutation::set_task_blocked_by(data, ids[index], blocked_by)
        })?;
        Ok(ids)
    })
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct BatchUpdateTasksInput {
    pub board_id: i64,
    /// 1 to 50 different active tasks, each with its own changes.
    pub tasks: Vec<BatchTaskChanges>,
}

pub struct BatchUpdateTasks;
impl Operation for BatchUpdateTasks {
    const NAME: &'static str = "task.batch_update";
    const DESCRIPTION: &'static str = "Change fields of up to 50 active tasks of one board at once, each with the same fields as task_update; labels replace a task's labels. Cardbe cannot undo this, so make sure which tasks the user means first. If any change is invalid none are saved, and the error's index is its zero-based position in tasks.";
    const ACCESS: Access = Access::Tasks;
    type Input = BatchUpdateTasksInput;
    type Output = dto::TaskIds;
    fn board(input: &BatchUpdateTasksInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: BatchUpdateTasksInput,
    ) -> Result<dto::TaskIds, DomainError> {
        valid_batch(&input.tasks)?;
        commit(host, input.board_id, |data| {
            let mut seen = HashSet::new();
            let changed = tasks::each(input.tasks, |_, mut changes| {
                let task_id = changes.task_id;
                if !seen.insert(task_id) {
                    return Err(DomainError::InvalidArgument);
                }
                let mut task = editable_task(data, task_id)?;
                let blocked_by = changes.blocked_by.take();
                changes.apply(&mut task);
                // Only drop relationships for now: new ones are checked against
                // the whole batch, whatever the order of its tasks.
                if let Some(next) = &blocked_by {
                    task.blocked_by.retain(|id| next.contains(id));
                }
                tasks::update_task(data, task_id, task)?;
                Ok((task_id, blocked_by))
            })?;
            let task_ids = tasks::each(changed, |_, (task_id, blocked_by)| {
                if let Some(blocked_by) = blocked_by {
                    mutation::set_task_blocked_by(data, task_id, blocked_by)?;
                }
                Ok(task_id)
            })?;
            Ok(dto::TaskIds { task_ids })
        })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CheckTaskItemInput {
    pub board_id: i64,
    pub task_id: i64,
    /// The `id` of one of the task's checklist `items`.
    pub item_id: String,
    /// `true` checks the item, `false` unchecks it.
    pub completed: bool,
}

pub struct CheckTaskItem;
impl Operation for CheckTaskItem {
    const NAME: &'static str = "task.check_item";
    const DESCRIPTION: &'static str = "Check or uncheck one checklist item of an active task, leaving the rest of the checklist unchanged. An item the task does not have is an invalid argument.";
    const ACCESS: Access = Access::Tasks;
    type Input = CheckTaskItemInput;
    type Output = dto::TaskResult;
    fn board(input: &CheckTaskItemInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: CheckTaskItemInput,
    ) -> Result<dto::TaskResult, DomainError> {
        commit_then(
            host,
            input.board_id,
            |data| tasks::set_item_completed(data, input.task_id, &input.item_id, input.completed),
            |data, ()| active_task(data, input.board_id, input.task_id),
        )
        .map(|task| dto::TaskResult { task })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MoveTaskInput {
    pub board_id: i64,
    pub task_id: i64,
    /// Destination column. A column with sort rules displays tasks sorted;
    /// the position still sets the manual order shown without them.
    pub column_id: i64,
    /// Place the task before this task; omit to place it last.
    #[serde(default)]
    pub before_task_id: Option<i64>,
}

pub struct MoveTask;
impl Operation for MoveTask {
    const NAME: &'static str = "task.move";
    const DESCRIPTION: &'static str = "Move an active task to a position in a column.";
    const ACCESS: Access = Access::Tasks;
    type Input = MoveTaskInput;
    type Output = dto::TaskResult;
    fn board(input: &MoveTaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: MoveTaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        commit_then(
            host,
            input.board_id,
            |data| tasks::move_task(data, input.task_id, input.column_id, input.before_task_id),
            |data, ()| active_task(data, input.board_id, input.task_id),
        )
        .map(|task| dto::TaskResult { task })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TransferTaskInput {
    pub board_id: i64,
    pub task_id: i64,
    /// A different board that receives the task.
    pub target_board_id: i64,
    /// Column of the target board that receives the task at its end.
    pub target_column_id: i64,
}

pub struct TransferTask;
impl Operation for TransferTask {
    const NAME: &'static str = "task.transfer";
    const DESCRIPTION: &'static str = "Move an active task to the end of a column on another board. The result has the task's new ID; the old ID stops working, and the task no longer waits on or blocks tasks of the old board or stays in the daily plan. Use task_move within a board.";
    const ACCESS: Access = Access::Tasks;
    type Input = TransferTaskInput;
    type Output = dto::TaskResult;
    /// The source; `run` checks the target board.
    fn board(input: &TransferTaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        input: TransferTaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        if !context.grants.allows(input.target_board_id, Self::ACCESS) {
            return Err(DomainError::PermissionDenied);
        }
        if input.board_id == input.target_board_id {
            return Err(DomainError::InvalidArgument);
        }
        let (target, id) = board_write::transfer(
            host,
            input.board_id,
            input.task_id,
            input.target_board_id,
            input.target_column_id,
        )?;
        Ok(dto::TaskResult {
            task: active_task(&target, input.target_board_id, id)?,
        })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TaskInput {
    pub board_id: i64,
    pub task_id: i64,
}

pub struct ArchiveTask;
impl Operation for ArchiveTask {
    const NAME: &'static str = "task.archive";
    const DESCRIPTION: &'static str = "Archive an active task; task.restore brings it back. A recurring task that is not done is replaced by its next occurrence; a done one already left it when completed.";
    const ACCESS: Access = Access::Tasks;
    type Input = TaskInput;
    type Output = dto::ArchiveResult;
    fn board(input: &TaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: TaskInput,
    ) -> Result<dto::ArchiveResult, DomainError> {
        commit(host, input.board_id, |data| {
            let next = archive_task_in(data, input.task_id, now())?;
            let archived = data
                .archives
                .last()
                .map(|archive| archive.task.clone())
                .ok_or(DomainError::TaskNotFound)?;
            Ok(dto::ArchiveResult {
                task: dto::Task::new(input.board_id, None, true, archived)?,
                next_task: next
                    .map(|id| active_task(data, input.board_id, id))
                    .transpose()?,
            })
        })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RestoreTaskInput {
    pub board_id: i64,
    pub task_id: i64,
    /// Column that receives the task at its end.
    pub column_id: i64,
}

pub struct RestoreTask;
impl Operation for RestoreTask {
    const NAME: &'static str = "task.restore";
    const DESCRIPTION: &'static str = "Restore an archived task to the end of a column.";
    const ACCESS: Access = Access::Tasks;
    type Input = RestoreTaskInput;
    type Output = dto::TaskResult;
    fn board(input: &RestoreTaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: RestoreTaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        commit_then(
            host,
            input.board_id,
            |data| unarchive_task_in(data, input.column_id, input.task_id),
            |data, _| active_task(data, input.board_id, input.task_id),
        )
        .map(|task| dto::TaskResult { task })
    }
}

pub struct CompleteTask;
impl Operation for CompleteTask {
    const NAME: &'static str = "task.complete";
    const DESCRIPTION: &'static str = "Complete an active task by moving it to the end of the board's done column, or by archiving it when the board has none. A recurring task continues with its next occurrence.";
    const ACCESS: Access = Access::Tasks;
    type Input = TaskInput;
    type Output = dto::TaskResult;
    fn board(input: &TaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: TaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        commit_then(
            host,
            input.board_id,
            |data| completion::complete_tasks(data, &[input.task_id], now()),
            |data, ()| {
                if mutation::task_position(data, input.task_id).is_ok() {
                    return active_task(data, input.board_id, input.task_id);
                }
                let archived = data
                    .archives
                    .iter()
                    .rev()
                    .find(|archive| archive.task.id == input.task_id)
                    .map(|archive| archive.task.clone())
                    .ok_or(DomainError::TaskNotFound)?;
                dto::Task::new(input.board_id, None, true, archived)
            },
        )
        .map(|task| dto::TaskResult { task })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReopenTaskInput {
    pub board_id: i64,
    pub task_id: i64,
    /// Column that receives the task at its end; not the done column.
    pub column_id: i64,
}

pub struct ReopenTask;
impl Operation for ReopenTask {
    const NAME: &'static str = "task.reopen";
    const DESCRIPTION: &'static str = "Reopen a completed task: move it out of the done column, or restore it from the archive, to the end of another column.";
    const ACCESS: Access = Access::Tasks;
    type Input = ReopenTaskInput;
    type Output = dto::TaskResult;
    fn board(input: &ReopenTaskInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: ReopenTaskInput,
    ) -> Result<dto::TaskResult, DomainError> {
        commit_then(
            host,
            input.board_id,
            |data| completion::reopen_tasks(data, &[input.task_id], input.column_id),
            |data, ()| active_task(data, input.board_id, input.task_id),
        )
        .map(|task| dto::TaskResult { task })
    }
}

pub struct ListTaskReminders;
impl Operation for ListTaskReminders {
    const NAME: &'static str = "task.reminder_list";
    const DESCRIPTION: &'static str = "List a board's open tasks that have their own reminder, plus the general reminder used by all others. Reminders notify the user on this device before a task is due.";
    const ACCESS: Access = Access::Read;
    type Input = BoardInput;
    type Output = dto::TaskReminders;
    fn board(input: &BoardInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: BoardInput,
    ) -> Result<dto::TaskReminders, DomainError> {
        let (notifications_enabled, general_minutes) = {
            let guard = lock_app(host.app_data()?)?;
            let settings = &guard.stored.settings;
            (settings.notify_enabled, settings.notify_reminder_minutes)
        };
        let reader = reader(host, input.board_id)?;
        let reminders = task_reminders::list(&reader.db.connection, input.board_id)
            .map_err(|error| DomainError::Internal(error.to_string()))?
            .into_iter()
            .map(|reminder| dto::TaskReminder {
                task_id: reminder.task_id,
                title: reminder.title,
                due_time: reminder.due_time,
                minutes: reminder.minutes,
            })
            .collect();
        Ok(dto::TaskReminders {
            notifications_enabled,
            general_minutes,
            reminders,
        })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SetTaskRemindersInput {
    pub board_id: i64,
    /// 1 to 50 active tasks. They need a due time unless `minutes` is `null`.
    pub task_ids: Vec<i64>,
    /// Required. Minutes before the due time: 5, 15, 30, 60 or 1440 (a day);
    /// 0 notifies only when due, and `null` returns to the general reminder.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schemars(required, extend("type" = ["integer", "null"], "enum" = [0, 5, 15, 30, 60, 1440, null]))]
    pub minutes: Option<u32>,
}

pub struct SetTaskReminders;
impl Operation for SetTaskReminders {
    const NAME: &'static str = "task.reminder_set";
    const DESCRIPTION: &'static str = "Set how long before they are due the user is reminded of active tasks, on this device only. If any task is missing or has no due time none are changed, and the error's index is its zero-based position in task_ids.";
    const ACCESS: Access = Access::Tasks;
    type Input = SetTaskRemindersInput;
    type Output = dto::TaskIds;
    fn board(input: &SetTaskRemindersInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: SetTaskRemindersInput,
    ) -> Result<dto::TaskIds, DomainError> {
        valid_batch(&input.task_ids)?;
        if input
            .minutes
            .is_some_and(|minutes| !REMINDER_MINUTES.contains(&minutes))
        {
            return Err(DomainError::InvalidArgument);
        }
        let internal = |error: rusqlite::Error| DomainError::Internal(error.to_string());
        let guard = lock_app(host.app_data()?)?;
        // Reminders are local to this device and leave the board unchanged, so
        // tasks of read-only shared boards can have them, as in the app.
        let tx = guard
            .database
            .connection
            .unchecked_transaction()
            .map_err(internal)?;
        let task_ids = tasks::each(input.task_ids, |_, task_id| {
            let has_due = task_reminders::has_due_time(&tx, input.board_id, task_id)
                .map_err(internal)?
                .ok_or(DomainError::TaskNotFound)?;
            if input.minutes.is_some() && !has_due {
                return Err(DomainError::InvalidArgument);
            }
            task_reminders::set(&tx, input.board_id, task_id, input.minutes).map_err(internal)?;
            Ok(task_id)
        })?;
        tx.commit().map_err(internal)?;
        Ok(dto::TaskIds { task_ids })
    }
}

/// The plan as the caller may see it.
fn visible_plan(database: &Database, grants: &Grants) -> Result<dto::DailyPlan, DomainError> {
    let all = daily_plan::read_planned(&database.connection)?;
    let total = all.len();
    let tasks = all
        .into_iter()
        .filter(|planned| grants.allows(planned.board_id, Access::Read))
        .map(|planned| {
            Ok(dto::PlannedTask {
                board_name: planned.board_name,
                column_name: planned.column_name,
                done: planned.done,
                task: dto::Task::new(
                    planned.board_id,
                    Some(planned.column_id),
                    false,
                    planned.task,
                )?,
            })
        })
        .collect::<Result<Vec<_>, DomainError>>()?;
    Ok(dto::DailyPlan {
        hidden_task_count: total - tasks.len(),
        tasks,
    })
}

pub struct GetDailyPlan;
impl Operation for GetDailyPlan {
    const NAME: &'static str = "daily_plan.get";
    const DESCRIPTION: &'static str = "List the tasks in the user's daily plan, in planned order, from the boards this client may access.";
    const ACCESS: Access = Access::Read;
    type Input = NoInput;
    type Output = dto::DailyPlan;
    fn board(_: &NoInput) -> Option<i64> {
        None
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        _: NoInput,
    ) -> Result<dto::DailyPlan, DomainError> {
        let database =
            Database::open_search_reader(database_path(host)?).map_err(DomainError::repository)?;
        visible_plan(&database, &context.grants)
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct AddToDailyPlanInput {
    pub board_id: i64,
    /// Active tasks of the board, in the order to plan them.
    pub task_ids: Vec<i64>,
}

pub struct AddToDailyPlan;
impl Operation for AddToDailyPlan {
    const NAME: &'static str = "daily_plan.add";
    const DESCRIPTION: &'static str = "Add active tasks of one board to the end of the user's daily plan, which holds up to 100 tasks. Tasks already planned are skipped; if any task cannot be added, none are.";
    const ACCESS: Access = Access::DailyPlan;
    type Input = AddToDailyPlanInput;
    type Output = dto::DailyPlanAddResult;
    fn board(input: &AddToDailyPlanInput) -> Option<i64> {
        Some(input.board_id)
    }
    fn run(
        host: &dyn OperationHost,
        _: &OperationContext,
        input: AddToDailyPlanInput,
    ) -> Result<dto::DailyPlanAddResult, DomainError> {
        let added = {
            let guard = lock_app(host.app_data()?)?;
            // The plan is local to this device and leaves the board unchanged,
            // so tasks of read-only shared boards can be planned, as in the app.
            daily_plan::append(&guard.database.connection, input.board_id, &input.task_ids)?
        };
        if added > 0 {
            host.daily_plan_changed();
        }
        Ok(dto::DailyPlanAddResult { added })
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SetDailyPlanInput {
    /// Every task to keep or add, in the new order, without duplicates.
    /// Planned tasks left out are removed from the plan, not from their board.
    pub tasks: Vec<TaskInput>,
}

pub struct SetDailyPlan;
impl Operation for SetDailyPlan {
    const NAME: &'static str = "daily_plan.set";
    const DESCRIPTION: &'static str = "Replace the user's daily plan with active tasks in the given order, to reorder it or remove tasks. Call daily_plan_get first and include every task to keep; use daily_plan_add to only add tasks. Planned tasks on boards this client may not access are kept.";
    const ACCESS: Access = Access::DailyPlan;
    type Input = SetDailyPlanInput;
    type Output = dto::DailyPlan;
    /// Tasks may span boards, so `run` checks each one.
    fn board(_: &SetDailyPlanInput) -> Option<i64> {
        None
    }
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        input: SetDailyPlanInput,
    ) -> Result<dto::DailyPlan, DomainError> {
        if input
            .tasks
            .iter()
            .any(|task| !context.grants.allows(task.board_id, Self::ACCESS))
        {
            return Err(DomainError::PermissionDenied);
        }
        let tasks = input
            .tasks
            .into_iter()
            .map(|task| daily_plan::PlannedTask {
                board_id: task.board_id,
                task_id: task.task_id,
            })
            .collect();
        let (changed, plan) = {
            let guard = lock_app(host.app_data()?)?;
            let changed = daily_plan::replace_visible(
                &guard.database.connection,
                |board_id| context.grants.allows(board_id, Access::Read),
                tasks,
            )?;
            (changed, visible_plan(&guard.database, &context.grants))
        };
        if changed {
            host.daily_plan_changed();
        }
        plan
    }
}
