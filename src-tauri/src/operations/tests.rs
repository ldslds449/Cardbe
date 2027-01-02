use super::*;
use crate::{errors::CommandError, models::*, state::AppData};
use serde_json::json;
use std::sync::Mutex;

/// An isolated temporary database standing in for the desktop application.
pub(crate) struct TestHost {
    pub app: SharedAppData,
    pub changed: Mutex<Vec<i64>>,
    pub list_changes: Mutex<Vec<i64>>,
    pub plan_changes: Mutex<usize>,
    pub board_id: i64,
    pub other_board_id: i64,
    pub created: idempotency::Creations,
    // Declared last so the database closes before the directory is removed.
    _dir: TempDir,
}

struct TempDir(std::path::PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        if let Ok(canonical) = self.0.canonicalize() {
            if canonical.starts_with(std::env::temp_dir().canonicalize().unwrap()) {
                let _ = std::fs::remove_dir_all(canonical);
            }
        }
    }
}

impl OperationHost for TestHost {
    fn app_data(&self) -> Result<&SharedAppData, DomainError> {
        Ok(&self.app)
    }
    fn creations(&self) -> Result<&idempotency::Creations, DomainError> {
        Ok(&self.created)
    }
    fn board_changed(&self, board_id: i64) {
        self.changed.lock().unwrap().push(board_id);
    }
    fn board_list_changed(&self, board_id: i64) {
        self.list_changes.lock().unwrap().push(board_id);
    }
    fn daily_plan_changed(&self) {
        *self.plan_changes.lock().unwrap() += 1;
    }
}

fn column(id: i64, name: &str, tasks: Vec<Task>) -> Column {
    Column {
        id,
        name: name.into(),
        color: String::new(),
        sort_order: ColumnSort::Custom,
        sort_rules: Vec::new(),
        done: false,
        tasks,
    }
}

impl TestHost {
    pub fn new() -> Self {
        let dir =
            std::env::temp_dir().join(format!("cardbe-operations-{}", crate::plugins::types::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut loaded = crate::storage::load(&dir).unwrap();
        let board_id = loaded.database.active_board_id();
        let data = StoredData {
            columns: vec![
                column(
                    1,
                    "待辦 😀",
                    vec![
                        Task {
                            id: 10,
                            title: "Write report".into(),
                            description: "季度報告".into(),
                            created_time: 1_700_000_000_000,
                            ..Task::default()
                        },
                        Task {
                            id: 11,
                            title: "Legacy".into(),
                            // Saved before creation times: start_time is the creation.
                            start_time: 1_600_000_000_000,
                            ..Task::default()
                        },
                    ],
                ),
                column(2, "Done", Vec::new()),
            ],
            ..StoredData::default()
        };
        loaded
            .database
            .replace_board_as_local_edit(board_id, &data)
            .unwrap();
        let other_board_id = loaded
            .database
            .create_board_with_data(
                "Other",
                &StoredData {
                    columns: vec![column(1, "Inbox", Vec::new())],
                    ..StoredData::default()
                },
            )
            .unwrap()
            .id;
        let mut app = AppData::new(
            loaded.stored,
            loaded.database,
            loaded.recovery_messages,
            loaded.archives_loaded,
        )
        .unwrap();
        app.load_active_board(board_id).unwrap();
        Self {
            app: Mutex::new(app),
            changed: Mutex::new(Vec::new()),
            list_changes: Mutex::new(Vec::new()),
            plan_changes: Mutex::new(0),
            board_id,
            other_board_id,
            created: Default::default(),
            _dir: TempDir(dir),
        }
    }
}

pub(crate) const ALL_PERMISSIONS: Permissions = Permissions {
    tasks: true,
    daily_plan: true,
    columns: true,
    boards: true,
};

/// `write` grants every permission.
pub(crate) fn context(client: &str, boards: &[i64], write: bool) -> OperationContext {
    OperationContext::new(
        Caller::Mcp {
            client_id: client.into(),
        },
        Grants {
            all_boards: false,
            boards: boards.iter().copied().collect(),
            permissions: if write {
                ALL_PERMISSIONS
            } else {
                Permissions::default()
            },
        },
    )
}

fn call(
    host: &TestHost,
    context: &OperationContext,
    name: &str,
    arguments: serde_json::Value,
) -> Result<serde_json::Value, OperationError> {
    dispatch(host, context, name, arguments)
}

fn domain(error: OperationError) -> serde_json::Value {
    match error {
        OperationError::Domain(error) => serde_json::to_value(CommandError::from(error)).unwrap(),
        other => panic!("expected a domain error, got {other:?}"),
    }
}

#[test]
fn registry_names_are_unique_valid_tool_names_with_object_schemas() {
    let mut names = std::collections::HashSet::new();
    for operation in &OPERATIONS {
        assert!(names.insert(operation.name), "{}", operation.name);
        assert!(operation
            .name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b == b'.' || b == b'_'));
        assert!(!operation.description.is_empty());
        for schema in [(operation.input_schema)(), (operation.output_schema)()] {
            assert_eq!(schema["type"], "object", "{}", operation.name);
        }
    }
    let create = (OPERATIONS
        .iter()
        .find(|operation| operation.name == "task.create")
        .unwrap()
        .input_schema)();
    let required = create["required"].as_array().unwrap();
    for field in ["board_id", "column_id", "title"] {
        assert!(required.contains(&json!(field)));
    }
    assert!(!required.contains(&json!("description")));
    assert_eq!(create["additionalProperties"], false);
}

#[test]
fn registry_writes_are_visible_to_plugin_reads_and_share_their_validation() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let created = call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": host.board_id, "column_id": 2, "title": "Plan 🚀",
               "labels": ["工作"], "items": [{"text": "Draft"}], "due_time": 1_800_000_000_000u64}),
    )
    .unwrap();
    let task = &created["task"];
    assert_eq!(task["column_id"], 2);
    assert_eq!(task["archived"], false);
    assert!(task["created_time"].as_u64().unwrap() > 1_700_000_000_000);
    assert_eq!(task["items"][0]["id"].as_str().unwrap().len(), 36);

    // The plugin WIT read path observes the same committed task.
    let path = host.app.lock().unwrap().database.path().to_path_buf();
    let reader = crate::plugins::board::Reader::open(path, host.board_id).unwrap();
    let stored = reader
        .get_task(task["id"].as_i64().unwrap(), false)
        .unwrap();
    assert_eq!(stored.task.title, "Plan 🚀");
    assert_eq!(stored.column_id, Some(2));

    // Both adapters reject the same invalid task through the shared validation.
    assert!(matches!(
        call(
            &host,
            &writer,
            "task.create",
            json!({"board_id": host.board_id, "column_id": 2, "title": "  "})
        ),
        Err(OperationError::InvalidInput)
    ));
    let mut data = host
        .app
        .lock()
        .unwrap()
        .database
        .read_board_complete(host.board_id)
        .unwrap();
    assert!(matches!(
        tasks::create_task(
            &mut data,
            2,
            Task {
                title: "  ".into(),
                ..Task::default()
            },
            1
        ),
        Err(DomainError::InvalidArgument)
    ));
}

#[test]
fn writes_install_into_the_open_board_without_entering_undo() {
    let host = TestHost::new();
    host.app
        .lock()
        .unwrap()
        .undo_history
        .push_back(StoredData::default().into());
    let writer = context("writer", &[host.board_id], true);
    call(
        &host,
        &writer,
        "task.update",
        json!({"board_id": host.board_id, "task_id": 10, "title": "Final report",
               "due_time": 1_800_000_000_000u64}),
    )
    .unwrap();
    {
        let app = host.app.lock().unwrap();
        assert_eq!(app.stored.columns[0].tasks[0].title, "Final report");
        assert_eq!(app.stored.columns[0].tasks[0].description, "季度報告");
        // Older local snapshots would overwrite this change, so they are dropped.
        assert!(app.undo_history.is_empty());
    }
    assert_eq!(*host.changed.lock().unwrap(), vec![host.board_id]);

    // `null` clears a field; omitted fields stay unchanged.
    let cleared = call(
        &host,
        &writer,
        "task.update",
        json!({"board_id": host.board_id, "task_id": 10, "due_time": null}),
    )
    .unwrap();
    assert!(cleared["task"]["due_time"].is_null());
    assert_eq!(cleared["task"]["title"], "Final report");

    // An unchanged write saves nothing and notifies no one.
    call(
        &host,
        &writer,
        "task.update",
        json!({"board_id": host.board_id, "task_id": 10}),
    )
    .unwrap();
    assert_eq!(host.changed.lock().unwrap().len(), 2);
}

#[test]
fn legacy_tasks_keep_their_creation_time_when_updated() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let before = call(
        &host,
        &writer,
        "task.get",
        json!({"board_id": host.board_id, "task_id": 11}),
    )
    .unwrap();
    assert!(before["task"]["start_time"].is_null());
    assert_eq!(before["task"]["created_time"], 1_600_000_000_000u64);
    let after = call(
        &host,
        &writer,
        "task.update",
        json!({"board_id": host.board_id, "task_id": 11, "pinned": true}),
    )
    .unwrap();
    assert!(after["task"]["start_time"].is_null());
    assert_eq!(after["task"]["created_time"], 1_600_000_000_000u64);
}

#[test]
fn archive_and_restore_round_trip_and_recurring_tasks_continue() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let archived = call(
        &host,
        &writer,
        "task.archive",
        json!({"board_id": host.board_id, "task_id": 10}),
    )
    .unwrap();
    assert_eq!(archived["task"]["archived"], true);
    assert!(archived["next_task"].is_null());
    let page = call(
        &host,
        &writer,
        "task.list",
        json!({"board_id": host.board_id, "status": "archived"}),
    )
    .unwrap();
    assert_eq!(page["tasks"][0]["id"], 10);
    let restored = call(
        &host,
        &writer,
        "task.restore",
        json!({"board_id": host.board_id, "task_id": 10, "column_id": 2}),
    )
    .unwrap();
    assert_eq!(restored["task"]["column_id"], 2);
    assert_eq!(restored["task"]["description"], "季度報告");

    let due = 1_700_000_000_000u64;
    let recurring = call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": host.board_id, "column_id": 1, "title": "Routine",
               "due_time": due, "recurrence": {"frequency": "daily", "interval": 1}}),
    )
    .unwrap();
    let archived = call(
        &host,
        &writer,
        "task.archive",
        json!({"board_id": host.board_id, "task_id": recurring["task"]["id"]}),
    )
    .unwrap();
    let next = &archived["next_task"];
    assert_ne!(next["id"], recurring["task"]["id"]);
    assert!(next["due_time"].as_u64().unwrap() > due);
}

#[test]
fn writes_record_task_events_as_local_changes() {
    use crate::task_events::{EventKind::*, EventOrigin};
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let events = |after: Option<i64>| {
        let app = host.app.lock().unwrap();
        crate::task_events::list(&app.database.connection, host.board_id, None, after).unwrap()
    };
    let start = events(None).last().map(|event| event.id);

    let created = call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": host.board_id, "column_id": 1, "title": "Plan"}),
    )
    .unwrap();
    let id = created["task"]["id"].as_i64().unwrap();
    call(
        &host,
        &writer,
        "task.move",
        json!({"board_id": host.board_id, "task_id": id, "column_id": 2}),
    )
    .unwrap();
    call(
        &host,
        &writer,
        "task.archive",
        json!({"board_id": host.board_id, "task_id": id}),
    )
    .unwrap();
    call(
        &host,
        &writer,
        "task.restore",
        json!({"board_id": host.board_id, "task_id": id, "column_id": 1}),
    )
    .unwrap();
    // Changes that keep the task in place record no lifecycle event.
    call(
        &host,
        &writer,
        "task.update",
        json!({"board_id": host.board_id, "task_id": id, "title": "Plan B"}),
    )
    .unwrap();

    let recorded = events(start);
    assert!(recorded
        .iter()
        .all(|event| event.task_id == id && event.origin == EventOrigin::Local));
    assert!(recorded
        .iter()
        .all(|event| event.plugin_instance_id.is_none()));
    assert_eq!(
        recorded
            .iter()
            .map(|event| (event.kind, event.from_column_id, event.to_column_id))
            .collect::<Vec<_>>(),
        vec![
            (Created, None, Some(1)),
            (Moved, Some(1), Some(2)),
            (Archived, Some(2), None),
            (Restored, None, Some(1)),
        ]
    );
}

#[test]
fn checking_an_item_leaves_the_rest_of_the_checklist_unchanged() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let created = call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": host.board_id, "column_id": 1, "title": "Release",
               "items": [{"text": "測試"}, {"text": "Publish", "completed": true}]}),
    )
    .unwrap();
    let task_id = created["task"]["id"].as_i64().unwrap();
    let item_id = created["task"]["items"][0]["id"].clone();
    host.app
        .lock()
        .unwrap()
        .undo_history
        .push_back(StoredData::default().into());
    let check = |item_id: &serde_json::Value, completed: bool| {
        call(
            &host,
            &writer,
            "task.check_item",
            json!({"board_id": host.board_id, "task_id": task_id,
                   "item_id": item_id, "completed": completed}),
        )
    };
    let checked = check(&item_id, true).unwrap();
    let mut expected = created["task"].clone();
    expected["items"][0]["completed"] = json!(true);
    assert_eq!(checked["task"], expected);
    assert!(host.app.lock().unwrap().undo_history.is_empty());
    // Setting the same state again saves nothing.
    assert_eq!(check(&item_id, true).unwrap()["task"], expected);
    assert_eq!(host.changed.lock().unwrap().len(), 2);
    assert_eq!(check(&item_id, false).unwrap()["task"], created["task"]);

    assert!(matches!(
        check(&json!("missing"), true),
        Err(OperationError::InvalidInput)
    ));
    assert_eq!(
        domain(
            call(
                &host,
                &writer,
                "task.check_item",
                json!({"board_id": host.board_id, "task_id": 999,
                       "item_id": item_id, "completed": true}),
            )
            .unwrap_err()
        )["code"],
        "TASK_NOT_FOUND"
    );
}

#[test]
fn labels_list_active_use_by_recency_and_respect_grants() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let list = || {
        call(
            &host,
            &writer,
            "label.list",
            json!({"board_id": host.board_id}),
        )
        .unwrap()
    };
    assert_eq!(list(), json!({"labels": []}));
    let mut ids = Vec::new();
    for labels in [json!(["bug"]), json!(["工作 😀"]), json!(["bug", "alpha"])] {
        let created = call(
            &host,
            &writer,
            "task.create",
            json!({"board_id": host.board_id, "column_id": 1, "title": "T", "labels": labels}),
        )
        .unwrap();
        ids.push(created["task"]["id"].as_i64().unwrap());
    }
    assert_eq!(
        list(),
        json!({"labels": [
            {"name": "alpha", "task_count": 1},
            {"name": "bug", "task_count": 2},
            {"name": "工作 😀", "task_count": 1},
        ]})
    );
    // Labels left only on archived tasks are not offered, as in the app.
    call(
        &host,
        &writer,
        "task.archive",
        json!({"board_id": host.board_id, "task_id": ids[1]}),
    )
    .unwrap();
    assert_eq!(list()["labels"].as_array().unwrap().len(), 2);
    assert!(matches!(
        call(
            &host,
            &writer,
            "label.list",
            json!({"board_id": host.other_board_id})
        ),
        Err(OperationError::PermissionDenied)
    ));
}

#[test]
fn daily_plan_hides_other_boards_and_appends_in_order() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let both = context("both", &[host.board_id, host.other_board_id], true);
    let add = |context: &OperationContext, board_id: i64, task_ids: &[i64]| {
        call(
            &host,
            context,
            "daily_plan.add",
            json!({"board_id": board_id, "task_ids": task_ids}),
        )
    };
    let other = call(
        &host,
        &both,
        "task.create",
        json!({"board_id": host.other_board_id, "column_id": 1, "title": "Private"}),
    )
    .unwrap()["task"]["id"]
        .as_i64()
        .unwrap();
    assert_eq!(
        add(&both, host.other_board_id, &[other]).unwrap()["added"],
        1
    );
    assert_eq!(
        add(&writer, host.board_id, &[11, 10, 11]).unwrap()["added"],
        2
    );
    assert_eq!(add(&writer, host.board_id, &[10]).unwrap()["added"], 0);
    assert_eq!(*host.plan_changes.lock().unwrap(), 2);

    let plan = call(&host, &writer, "daily_plan.get", json!({})).unwrap();
    assert_eq!(plan["hidden_task_count"], 1);
    assert!(!plan.to_string().contains("Private"));
    let tasks = plan["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[0]["task"]["id"], 11);
    assert_eq!(tasks[1]["task"]["id"], 10);
    assert_eq!(tasks[1]["column_name"], "待辦 😀");
    assert_eq!(tasks[1]["task"]["column_id"], 1);
    assert_eq!(tasks[1]["done"], false);
    let all = call(&host, &both, "daily_plan.get", json!({})).unwrap();
    assert_eq!(all["tasks"][0]["task"]["title"], "Private");
    assert_eq!(all["hidden_task_count"], 0);

    assert!(matches!(
        add(&writer, host.other_board_id, &[other]),
        Err(OperationError::PermissionDenied)
    ));
    // One missing task rejects the whole call.
    let fresh = call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": host.board_id, "column_id": 1, "title": "Fresh"}),
    )
    .unwrap()["task"]["id"]
        .as_i64()
        .unwrap();
    assert_eq!(
        domain(add(&writer, host.board_id, &[fresh, 999]).unwrap_err())["code"],
        "TASK_NOT_FOUND"
    );
    assert_eq!(
        call(&host, &writer, "daily_plan.get", json!({})).unwrap(),
        plan
    );
    assert_eq!(*host.plan_changes.lock().unwrap(), 2);
}

#[test]
fn setting_the_daily_plan_reorders_and_removes_but_keeps_hidden_tasks() {
    let host = TestHost::new();
    let (board, other) = (host.board_id, host.other_board_id);
    let writer = context("writer", &[board], true);
    let both = context("both", &[board, other], true);
    let create = |board_id: i64| {
        call(
            &host,
            &both,
            "task.create",
            json!({"board_id": board_id, "column_id": 1, "title": "T"}),
        )
        .unwrap()["task"]["id"]
            .as_i64()
            .unwrap()
    };
    let (hidden, fresh) = (create(other), create(board));
    let set = |context: &OperationContext, tasks: &[(i64, i64)]| {
        let tasks: Vec<_> = tasks
            .iter()
            .map(|(board_id, task_id)| json!({"board_id": board_id, "task_id": task_id}))
            .collect();
        call(&host, context, "daily_plan.set", json!({"tasks": tasks}))
    };
    let order = || {
        call(&host, &both, "daily_plan.get", json!({})).unwrap()["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|planned| {
                (
                    planned["task"]["board_id"].as_i64().unwrap(),
                    planned["task"]["id"].as_i64().unwrap(),
                )
            })
            .collect::<Vec<_>>()
    };

    // A caller with both boards arranges tasks across them.
    let plan = [(board, 10), (other, hidden), (board, 11)];
    set(&both, &plan).unwrap();
    assert_eq!(order(), plan);

    // Another caller reorders and adds around the task it cannot see.
    let result = set(&writer, &[(board, 11), (board, fresh), (board, 10)]).unwrap();
    assert_eq!(result["hidden_task_count"], 1);
    assert_eq!(result["tasks"].as_array().unwrap().len(), 3);
    assert_eq!(
        order(),
        [(board, 11), (other, hidden), (board, fresh), (board, 10)]
    );
    assert_eq!(*host.plan_changes.lock().unwrap(), 2);

    // Rejected and unchanged calls save nothing and notify no one.
    let before = order();
    assert!(matches!(
        set(&writer, &[(board, 10), (board, 10)]),
        Err(OperationError::InvalidInput)
    ));
    assert!(matches!(
        set(&writer, &[(board, 10), (other, hidden)]),
        Err(OperationError::PermissionDenied)
    ));
    assert_eq!(
        domain(set(&writer, &[(board, 10), (board, 999)]).unwrap_err())["code"],
        "TASK_NOT_FOUND"
    );
    assert!(matches!(
        set(&context("reader", &[board], false), &[]),
        Err(OperationError::UnknownOperation)
    ));
    set(&writer, &[(board, 11), (board, fresh), (board, 10)]).unwrap();
    assert_eq!(order(), before);
    assert_eq!(*host.plan_changes.lock().unwrap(), 2);

    // Clearing the visible plan keeps the hidden task and every board task.
    let cleared = set(&writer, &[]).unwrap();
    assert_eq!(cleared, json!({"tasks": [], "hidden_task_count": 1}));
    assert_eq!(order(), [(other, hidden)]);
    assert!(call(
        &host,
        &writer,
        "task.get",
        json!({"board_id": board, "task_id": 10})
    )
    .is_ok());
}

fn all_boards(client: &str) -> OperationContext {
    let mut context = context(client, &[], true);
    context.grants.all_boards = true;
    context
}

#[test]
fn boards_are_created_once_only_for_clients_with_all_boards() {
    let host = TestHost::new();
    let create = |context: &OperationContext, arguments: serde_json::Value| {
        call(&host, context, "board.create", arguments)
    };
    // A client limited to selected boards could not reach the new board.
    let limited = context("limited", &[host.board_id, host.other_board_id], true);
    assert!(visible(&limited.grants).all(|operation| operation.name != "board.create"));
    assert!(matches!(
        create(&limited, json!({"name": "No"})),
        Err(OperationError::UnknownOperation)
    ));
    let mut reader = all_boards("reader");
    reader.grants.permissions = Permissions::default();
    assert!(matches!(
        create(&reader, json!({"name": "No"})),
        Err(OperationError::UnknownOperation)
    ));

    let writer = all_boards("writer");
    let first = create(
        &writer,
        json!({"name": "  專案 🚀 ", "idempotency_key": "k"}),
    )
    .unwrap();
    assert_eq!(first["board"]["name"], "專案 🚀");
    assert_eq!(first["board"]["role"], "owner");
    assert_eq!(first["board"]["writable"], true);
    let id = first["board"]["id"].as_i64().unwrap();
    let again = create(
        &writer,
        json!({"name": "  專案 🚀 ", "idempotency_key": "k"}),
    )
    .unwrap();
    assert_eq!(again, first);
    assert!(matches!(
        create(&writer, json!({"name": "Else", "idempotency_key": "k"})),
        Err(OperationError::InvalidInput)
    ));
    assert_eq!(
        domain(create(&writer, json!({"name": "  "})).unwrap_err())["code"],
        "BOARD_NAME_REQUIRED"
    );
    assert!(matches!(
        create(&writer, json!({"name": "x".repeat(4097)})),
        Err(OperationError::InvalidInput)
    ));
    assert_eq!(*host.list_changes.lock().unwrap(), vec![id]);
    {
        let app = host.app.lock().unwrap();
        // The open board stays open, and the in-memory list has the new one.
        assert_eq!(app.active_board_id, host.board_id);
        assert_eq!(app.boards.iter().filter(|board| board.id == id).count(), 1);
        assert_eq!(app.boards.len(), 3);
    }
    let column = call(
        &host,
        &writer,
        "column.create",
        json!({"board_id": id, "name": "Todo"}),
    )
    .unwrap();
    call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": id, "column_id": column["column"]["id"], "title": "First"}),
    )
    .unwrap();
}

#[test]
fn only_owned_granted_boards_can_be_renamed() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let rename = |context: &OperationContext, board_id: i64, name: &str| {
        call(
            &host,
            context,
            "board.rename",
            json!({"board_id": board_id, "name": name}),
        )
    };
    let renamed = rename(&writer, host.board_id, " 工作 ").unwrap();
    assert_eq!(renamed["board"]["name"], "工作");
    let listed = call(&host, &writer, "board.list", json!({})).unwrap();
    assert_eq!(listed["boards"][0], renamed["board"]);
    assert!(host
        .app
        .lock()
        .unwrap()
        .boards
        .iter()
        .any(|board| board.id == host.board_id && board.name == "工作"));
    // The same name again saves nothing.
    rename(&writer, host.board_id, "工作").unwrap();
    assert_eq!(*host.list_changes.lock().unwrap(), vec![host.board_id]);

    assert_eq!(
        domain(rename(&writer, host.board_id, " ").unwrap_err())["code"],
        "BOARD_NAME_REQUIRED"
    );
    assert!(matches!(
        rename(&writer, host.other_board_id, "No"),
        Err(OperationError::PermissionDenied)
    ));
    assert_eq!(
        domain(rename(&all_boards("all"), 9999, "No").unwrap_err())["code"],
        "BOARD_NOT_FOUND"
    );
    // Editors of a shared board may change its tasks but not its name.
    host.app
        .lock()
        .unwrap()
        .database
        .set_shared_board(host.board_id, BoardRole::Editor, SyncStatus::Synced, 1)
        .unwrap();
    assert!(matches!(
        rename(&writer, host.board_id, "No"),
        Err(OperationError::PermissionDenied)
    ));
    assert_eq!(host.list_changes.lock().unwrap().len(), 1);
}

#[test]
fn transferring_a_task_needs_both_boards_and_returns_its_new_id() {
    let host = TestHost::new();
    let (board, other) = (host.board_id, host.other_board_id);
    let both = context("both", &[board, other], true);
    let transfer = |context: &OperationContext, arguments: serde_json::Value| {
        call(&host, context, "task.transfer", arguments)
    };
    let arguments = json!({"board_id": board, "task_id": 10,
                           "target_board_id": other, "target_column_id": 1});

    // Nothing moves unless both boards are granted and writable.
    for boards in [[board], [other]] {
        assert!(matches!(
            transfer(&context("one", &boards, true), arguments.clone()),
            Err(OperationError::PermissionDenied)
        ));
    }
    for viewer in [board, other] {
        let role = |role| {
            host.app
                .lock()
                .unwrap()
                .database
                .set_shared_board(viewer, role, SyncStatus::Local, 0)
                .unwrap()
        };
        role(BoardRole::Viewer);
        assert!(matches!(
            transfer(&both, arguments.clone()),
            Err(OperationError::PermissionDenied)
        ));
        role(BoardRole::Owner);
    }
    assert!(matches!(
        transfer(
            &both,
            json!({"board_id": board, "task_id": 10,
                   "target_board_id": board, "target_column_id": 2})
        ),
        Err(OperationError::InvalidInput)
    ));
    for (field, value, code) in [
        ("task_id", 999, "TASK_NOT_FOUND"),
        ("target_column_id", 99, "COLUMN_NOT_FOUND"),
    ] {
        let mut arguments = arguments.clone();
        arguments[field] = json!(value);
        assert_eq!(
            domain(transfer(&both, arguments).unwrap_err())["code"],
            code
        );
    }
    assert!(host.changed.lock().unwrap().is_empty());

    host.app
        .lock()
        .unwrap()
        .undo_history
        .push_back(StoredData::default().into());
    let before = call(
        &host,
        &both,
        "task.get",
        json!({"board_id": board, "task_id": 10}),
    )
    .unwrap();
    let moved = transfer(&both, arguments.clone()).unwrap();
    let id = moved["task"]["id"].as_i64().unwrap();
    let mut expected = before["task"].clone();
    expected["id"] = json!(id);
    expected["board_id"] = json!(other);
    expected["column_id"] = json!(1);
    assert_eq!(moved["task"], expected);
    assert_eq!(
        call(
            &host,
            &both,
            "task.get",
            json!({"board_id": other, "task_id": id})
        )
        .unwrap(),
        moved
    );
    {
        // The open source board is updated and older snapshots are dropped.
        let app = host.app.lock().unwrap();
        assert!(app.stored.columns[0].tasks.iter().all(|task| task.id != 10));
        assert!(app.undo_history.is_empty());
        let count = |id| {
            app.boards
                .iter()
                .find(|board| board.id == id)
                .unwrap()
                .task_count
        };
        assert_eq!((count(board), count(other)), (1, 1));
    }
    assert_eq!(*host.changed.lock().unwrap(), vec![board, other]);
    // A retry cannot move it twice.
    assert_eq!(
        domain(transfer(&both, arguments).unwrap_err())["code"],
        "TASK_NOT_FOUND"
    );

    // Moving into the open board installs it there as well.
    let back = transfer(
        &both,
        json!({"board_id": other, "task_id": id,
               "target_board_id": board, "target_column_id": 2}),
    )
    .unwrap();
    let app = host.app.lock().unwrap();
    assert_eq!(json!(app.stored.columns[1].tasks[0].id), back["task"]["id"]);
}

#[test]
fn moves_respect_custom_order_and_search_finds_unicode_text() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let moved = call(
        &host,
        &writer,
        "task.move",
        json!({"board_id": host.board_id, "task_id": 11, "column_id": 1, "before_task_id": 10}),
    )
    .unwrap();
    assert_eq!(moved["task"]["column_id"], 1);
    let columns = host.app.lock().unwrap().stored.columns.clone();
    assert_eq!(columns[0].tasks[0].id, 11);
    let found = call(
        &host,
        &writer,
        "task.list",
        json!({"board_id": host.board_id, "query": "季度報告"}),
    )
    .unwrap();
    assert_eq!(found["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(found["tasks"][0]["id"], 10);
    let listed = call(
        &host,
        &writer,
        "column.list",
        json!({"board_id": host.board_id}),
    )
    .unwrap();
    assert_eq!(listed["columns"][0]["name"], "待辦 😀");
    assert_eq!(listed["columns"][0]["sort_order"], "custom");
}

#[test]
fn done_columns_complete_and_reopen_tasks() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let board_id = host.board_id;

    // Without a done column, completing archives the task.
    let archived = call(
        &host,
        &writer,
        "task.complete",
        json!({"board_id": board_id, "task_id": 11}),
    )
    .unwrap();
    assert_eq!(archived["task"]["archived"], true);

    let updated = call(
        &host,
        &writer,
        "column.update",
        json!({"board_id": board_id, "column_id": 2, "done": true}),
    )
    .unwrap();
    assert_eq!(updated["column"]["done"], true);
    let listed = call(&host, &writer, "column.list", json!({"board_id": board_id})).unwrap();
    assert_eq!(listed["columns"][0]["done"], false);
    assert_eq!(listed["columns"][1]["done"], true);

    // Moving into the done column completes a task, as task.complete does.
    let moved = call(
        &host,
        &writer,
        "task.move",
        json!({"board_id": board_id, "task_id": 10, "column_id": 2}),
    )
    .unwrap();
    assert!(moved["task"]["completed_time"].as_u64().is_some());
    assert!(matches!(
        call(
            &host,
            &writer,
            "task.reopen",
            json!({"board_id": board_id, "task_id": 10, "column_id": 2}),
        ),
        Err(OperationError::InvalidInput)
    ));
    let reopened = call(
        &host,
        &writer,
        "task.reopen",
        json!({"board_id": board_id, "task_id": 10, "column_id": 1}),
    )
    .unwrap();
    assert_eq!(reopened["task"]["column_id"], 1);
    assert!(reopened["task"]["completed_time"].is_null());
    let completed = call(
        &host,
        &writer,
        "task.complete",
        json!({"board_id": board_id, "task_id": 10}),
    )
    .unwrap();
    assert_eq!(completed["task"]["column_id"], 2);
    assert!(completed["task"]["completed_time"].as_u64().is_some());

    // Archived tasks reopen into the chosen column.
    let restored = call(
        &host,
        &writer,
        "task.reopen",
        json!({"board_id": board_id, "task_id": 11, "column_id": 1}),
    )
    .unwrap();
    assert_eq!(restored["task"]["archived"], false);
    assert_eq!(restored["task"]["column_id"], 1);

    let cleared = call(
        &host,
        &writer,
        "column.update",
        json!({"board_id": board_id, "column_id": 2, "done": false}),
    )
    .unwrap();
    assert_eq!(cleared["column"]["done"], false);
    let app = host.app.lock().unwrap();
    assert_eq!(app.stored.done_column_id(), None);
    assert_eq!(app.stored.columns[1].tasks[0].completed_at, None);
}

#[test]
fn priorities_and_waiting_tasks_round_trip_with_shared_validation() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let board_id = host.board_id;
    let created = call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": board_id, "column_id": 1, "title": "Deploy",
               "priority": "urgent", "blocked_by": [10]}),
    )
    .unwrap();
    let id = created["task"]["id"].as_i64().unwrap();
    assert_eq!(created["task"]["priority"], "urgent");
    assert_eq!(created["task"]["blocked_by"], json!([10]));

    // Omitted fields stay; null clears the priority.
    let renamed = call(
        &host,
        &writer,
        "task.update",
        json!({"board_id": board_id, "task_id": id, "title": "Ship"}),
    )
    .unwrap();
    assert_eq!(renamed["task"]["priority"], "urgent");
    assert_eq!(renamed["task"]["blocked_by"], json!([10]));
    let cleared = call(
        &host,
        &writer,
        "task.update",
        json!({"board_id": board_id, "task_id": id, "priority": null, "blocked_by": [10, 11]}),
    )
    .unwrap();
    assert!(cleared["task"]["priority"].is_null());
    assert_eq!(cleared["task"]["blocked_by"], json!([10, 11]));

    // Waiting on itself, on a task that waits on it, or on unknown tasks fails.
    for (task_id, blocked_by) in [(id, json!([id])), (10, json!([id])), (id, json!([999]))] {
        assert!(matches!(
            call(
                &host,
                &writer,
                "task.update",
                json!({"board_id": board_id, "task_id": task_id, "blocked_by": blocked_by}),
            ),
            Err(OperationError::InvalidInput)
        ));
    }
    let fetched = call(
        &host,
        &writer,
        "task.get",
        json!({"board_id": board_id, "task_id": id}),
    )
    .unwrap();
    assert_eq!(fetched["task"]["blocked_by"], json!([10, 11]));
    assert!(fetched["task"]["completed_time"].is_null());
}

#[test]
fn grants_hide_write_operations_and_reject_other_boards() {
    let host = TestHost::new();
    let reader = context("reader", &[host.board_id], false);
    assert!(visible(&reader.grants).all(|operation| operation.access == Access::Read));
    assert!(matches!(
        call(
            &host,
            &reader,
            "task.create",
            json!({"board_id": host.board_id, "column_id": 1, "title": "No"})
        ),
        Err(OperationError::UnknownOperation)
    ));
    assert!(matches!(
        call(
            &host,
            &reader,
            "column.list",
            json!({"board_id": host.other_board_id})
        ),
        Err(OperationError::PermissionDenied)
    ));
    let writer = context("writer", &[host.board_id], true);
    assert!(matches!(
        call(
            &host,
            &writer,
            "task.create",
            json!({"board_id": host.other_board_id, "column_id": 1, "title": "No"})
        ),
        Err(OperationError::PermissionDenied)
    ));
    assert_eq!(visible(&context("none", &[], true).grants).count(), 0);
    assert!(host.changed.lock().unwrap().is_empty());
}

#[test]
fn callers_see_only_their_own_boards() {
    let host = TestHost::new();
    let first = context("first", &[host.board_id], true);
    let second = context("second", &[host.other_board_id], false);
    let ids = |context: &OperationContext| {
        call(&host, context, "board.list", json!({})).unwrap()["boards"]
            .as_array()
            .unwrap()
            .iter()
            .map(|board| {
                (
                    board["id"].as_i64().unwrap(),
                    board["writable"].as_bool().unwrap(),
                )
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&first), vec![(host.board_id, true)]);
    assert_eq!(ids(&second), vec![(host.other_board_id, false)]);
    assert_ne!(first.operation_id, second.operation_id);
    // Only the number of withheld boards is reported, never their names.
    let listed = call(&host, &second, "board.list", json!({})).unwrap();
    assert_eq!(listed["hidden_board_count"], 1);
    assert!(!listed.to_string().contains("待辦"));
}

#[test]
fn each_permission_offers_only_its_own_tools() {
    let host = TestHost::new();
    let none = Permissions::default();
    let reads = [
        "board.list",
        "column.list",
        "label.list",
        "task.list",
        "task.search",
        "task.get",
        "task.reminder_list",
        "daily_plan.get",
    ];
    let cases: [(Permissions, &[&str]); 5] = [
        (none, &[]),
        (
            Permissions {
                tasks: true,
                ..none
            },
            &[
                "task.create",
                "task.update",
                "task.batch_create",
                "task.batch_update",
                "task.check_item",
                "task.move",
                "task.transfer",
                "task.archive",
                "task.restore",
                "task.complete",
                "task.reopen",
                "task.reminder_set",
            ],
        ),
        (
            Permissions {
                daily_plan: true,
                ..none
            },
            &["daily_plan.add", "daily_plan.set"],
        ),
        (
            Permissions {
                columns: true,
                ..none
            },
            &["column.create", "column.update", "column.move"],
        ),
        (
            Permissions {
                boards: true,
                ..none
            },
            &["board.create", "board.rename"],
        ),
    ];
    for (permissions, writes) in cases {
        let mut context = all_boards("one");
        context.grants.permissions = permissions;
        let names: BTreeSet<_> = visible(&context.grants).map(|o| o.name).collect();
        assert_eq!(names, reads.iter().chain(writes).copied().collect());
        for operation in OPERATIONS.iter().filter(|o| !names.contains(o.name)) {
            assert!(matches!(
                call(&host, &context, operation.name, json!({})),
                Err(OperationError::UnknownOperation)
            ));
        }
    }
}

#[test]
fn writable_reflects_the_permissions_that_apply_to_the_board_role() {
    let host = TestHost::new();
    let none = Permissions::default();
    let board = |role, permissions| {
        let guard = host.app.lock().unwrap();
        let mut board = guard
            .database
            .boards()
            .unwrap()
            .into_iter()
            .find(|board| board.id == host.board_id)
            .unwrap();
        board.shared_role = role;
        let mut context = context("one", &[host.board_id], false);
        context.grants.permissions = permissions;
        handlers::visible_board(board, &context.grants).writable
    };
    use crate::models::BoardRole::{Editor, Owner, Viewer};
    for (permissions, owner, editor) in [
        (none, false, false),
        (
            Permissions {
                daily_plan: true,
                ..none
            },
            false,
            false,
        ),
        (
            Permissions {
                boards: true,
                ..none
            },
            true,
            false,
        ),
        (
            Permissions {
                columns: true,
                ..none
            },
            true,
            true,
        ),
        (
            Permissions {
                tasks: true,
                ..none
            },
            true,
            true,
        ),
    ] {
        assert_eq!(board(Owner, permissions), owner, "{permissions:?}");
        assert_eq!(board(Editor, permissions), editor, "{permissions:?}");
        assert!(!board(Viewer, permissions));
    }
}

#[test]
fn all_board_grants_cover_boards_created_later() {
    let host = TestHost::new();
    let mut all = context("all", &[], false);
    all.grants.all_boards = true;
    let later = host
        .app
        .lock()
        .unwrap()
        .database
        .create_board_with_data("Later", &StoredData::default())
        .unwrap()
        .id;
    let listed = call(&host, &all, "board.list", json!({})).unwrap();
    assert_eq!(listed["boards"].as_array().unwrap().len(), 3);
    assert_eq!(listed["hidden_board_count"], 0);
    call(&host, &all, "column.list", json!({"board_id": later})).unwrap();
    // The scope widens boards, not access: writes stay hidden without write.
    assert!(matches!(
        call(
            &host,
            &all,
            "column.create",
            json!({"board_id": later, "name": "New"})
        ),
        Err(OperationError::UnknownOperation)
    ));
}

#[test]
fn columns_are_created_in_place_and_shared_validation_rejects_bad_input() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let created = call(
        &host,
        &writer,
        "column.create",
        json!({"board_id": host.board_id, "name": "  進行中 🚧 ", "before_column_id": 2}),
    )
    .unwrap();
    let column = &created["column"];
    assert_eq!(column["name"], "進行中 🚧");
    assert_eq!(column["sort_order"], "custom");
    let id = column["id"].as_i64().unwrap();
    let names = |host: &TestHost| {
        call(
            host,
            &writer,
            "column.list",
            json!({"board_id": host.board_id}),
        )
        .unwrap()["columns"]
            .as_array()
            .unwrap()
            .iter()
            .map(|column| column["id"].as_i64().unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(names(&host), vec![1, id, 2]);
    assert_eq!(host.changed.lock().unwrap().as_slice(), [host.board_id]);

    // A task can be created in the new column straight away.
    call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": host.board_id, "column_id": id, "title": "Next"}),
    )
    .unwrap();

    for arguments in [
        json!({"board_id": host.board_id, "name": "   "}),
        json!({"board_id": host.board_id, "name": "A", "color": "x".repeat(65)}),
    ] {
        assert!(matches!(
            call(&host, &writer, "column.create", arguments),
            Err(OperationError::InvalidInput)
        ));
    }
    // A missing anchor fails without leaving a column behind.
    assert!(call(
        &host,
        &writer,
        "column.create",
        json!({"board_id": host.board_id, "name": "Orphan", "before_column_id": 999}),
    )
    .is_err());
    assert_eq!(names(&host).len(), 3);
    assert!(matches!(
        call(
            &host,
            &writer,
            "column.create",
            json!({"board_id": host.other_board_id, "name": "Elsewhere"}),
        ),
        Err(OperationError::PermissionDenied)
    ));
}

#[test]
fn invalid_arguments_and_domain_failures_map_to_public_errors() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    for arguments in [
        json!({"board_id": host.board_id, "task_id": 10, "unexpected": true}),
        json!({"board_id": "1", "task_id": 10}),
        json!({"task_id": 10}),
        json!([]),
    ] {
        assert!(matches!(
            call(&host, &writer, "task.get", arguments),
            Err(OperationError::InvalidInput)
        ));
    }
    assert!(matches!(
        call(
            &host,
            &writer,
            "task.list",
            json!({"board_id": host.board_id, "limit": 0})
        ),
        Err(OperationError::InvalidInput)
    ));
    assert!(matches!(
        call(&host, &writer, "sql.execute", json!({})),
        Err(OperationError::UnknownOperation)
    ));
    assert_eq!(
        domain(
            call(
                &host,
                &writer,
                "task.get",
                json!({"board_id": host.board_id, "task_id": 999})
            )
            .unwrap_err()
        ),
        json!({"code": "TASK_NOT_FOUND"})
    );
    assert_eq!(
        domain(
            call(
                &host,
                &writer,
                "task.create",
                json!({"board_id": host.board_id, "column_id": 99, "title": "x"})
            )
            .unwrap_err()
        ),
        json!({"code": "COLUMN_NOT_FOUND"})
    );
    // A granted board that was deleted is reported, not exposed as an internal error.
    let missing = context("writer", &[9_999], true);
    assert_eq!(
        domain(call(&host, &missing, "column.list", json!({"board_id": 9_999})).unwrap_err()),
        json!({"code": "BOARD_NOT_FOUND"})
    );
}

#[test]
fn read_only_shared_boards_reject_board_writes_but_can_be_planned() {
    let host = TestHost::new();
    host.app
        .lock()
        .unwrap()
        .database
        .set_shared_board(host.board_id, BoardRole::Viewer, SyncStatus::Synced, 1)
        .unwrap();
    let writer = context("writer", &[host.board_id], true);
    assert!(matches!(
        call(
            &host,
            &writer,
            "task.archive",
            json!({"board_id": host.board_id, "task_id": 10})
        ),
        Err(OperationError::PermissionDenied)
    ));
    // The daily plan is local and does not change the board.
    let plan = json!({"board_id": host.board_id, "task_ids": [10]});
    assert!(matches!(
        call(
            &host,
            &context("reader", &[host.board_id], false),
            "daily_plan.add",
            plan.clone()
        ),
        Err(OperationError::UnknownOperation)
    ));
    // Planning needs only its own permission.
    let mut planner = context("planner", &[host.board_id], false);
    planner.grants.permissions.daily_plan = true;
    assert_eq!(
        call(&host, &planner, "daily_plan.add", plan).unwrap()["added"],
        1
    );
    let empty = call(&host, &writer, "daily_plan.set", json!({"tasks": []})).unwrap();
    assert_eq!(empty["tasks"], json!([]));
    let plan = json!({"tasks": [{"board_id": host.board_id, "task_id": 10}]});
    let planned = call(&host, &writer, "daily_plan.set", plan).unwrap();
    assert_eq!(planned["tasks"][0]["task"]["id"], 10);
    assert_eq!(*host.plan_changes.lock().unwrap(), 3);
    let boards = call(&host, &writer, "board.list", json!({})).unwrap();
    assert_eq!(boards["boards"][0]["role"], "viewer");
    assert_eq!(boards["boards"][0]["writable"], false);
    assert!(host.changed.lock().unwrap().is_empty());
}

#[test]
fn task_reminders_are_set_together_without_changing_the_board() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let set = |context: &OperationContext, arguments: serde_json::Value| {
        let mut arguments = arguments;
        arguments["board_id"] = json!(host.board_id);
        call(&host, context, "task.reminder_set", arguments)
    };
    let list = || {
        call(
            &host,
            &writer,
            "task.reminder_list",
            json!({"board_id": host.board_id}),
        )
        .unwrap()
    };
    let due = 4_000_000_000_000_u64;
    let undated = call(
        &host,
        &writer,
        "task.batch_create",
        json!({"board_id": host.board_id, "tasks": [
            {"column_id": 1, "title": "No due"}]}),
    )
    .unwrap()["task_ids"][0]
        .clone();
    call(
        &host,
        &writer,
        "task.batch_update",
        json!({"board_id": host.board_id, "tasks": [
            {"task_id": 10, "due_time": due + 1}, {"task_id": 11, "due_time": due}]}),
    )
    .unwrap();
    {
        // Reminders also work on read-only shared boards, like in the app.
        let mut guard = host.app.lock().unwrap();
        guard.stored.settings.notify_enabled = true;
        guard.stored.settings.notify_reminder_minutes = 15;
        guard
            .database
            .set_shared_board(host.board_id, BoardRole::Viewer, SyncStatus::Synced, 1)
            .unwrap();
    }
    host.changed.lock().unwrap().clear();
    let before = stored_board(&host);
    assert_eq!(
        list(),
        json!({"notifications_enabled": true, "general_minutes": 15, "reminders": []})
    );

    let saved = set(&writer, json!({"task_ids": [10, 11], "minutes": 60})).unwrap();
    assert_eq!(saved["task_ids"], json!([10, 11]));
    set(&writer, json!({"task_ids": [10], "minutes": 0})).unwrap();
    let expected = json!([
        {"task_id": 11, "title": "Legacy", "due_time": due, "minutes": 60},
        {"task_id": 10, "title": "Write report", "due_time": due + 1, "minutes": 0},
    ]);
    assert_eq!(list()["reminders"], expected);

    for (task_ids, code) in [
        (json!([11, 999]), "TASK_NOT_FOUND"),
        (json!([11, undated]), "INVALID_ARGUMENT"),
    ] {
        assert_eq!(
            batch_error(set(&writer, json!({"task_ids": task_ids, "minutes": 5}))),
            (1, json!(code))
        );
    }
    for invalid in [
        // Leaving `minutes` out must not clear a reminder.
        json!({"task_ids": [11]}),
        json!({"task_ids": [11], "minutes": 7}),
        json!({"task_ids": [11], "minutes": -5}),
        json!({"task_ids": [], "minutes": 5}),
        json!({"task_ids": vec![11; 51], "minutes": 5}),
    ] {
        assert!(matches!(
            set(&writer, invalid),
            Err(OperationError::InvalidInput)
        ));
    }
    let elsewhere = context("elsewhere", &[host.other_board_id], true);
    assert!(matches!(
        set(&elsewhere, json!({"task_ids": [11], "minutes": 5})),
        Err(OperationError::PermissionDenied)
    ));
    assert!(matches!(
        call(
            &host,
            &elsewhere,
            "task.reminder_list",
            json!({"board_id": host.board_id})
        ),
        Err(OperationError::PermissionDenied)
    ));
    assert_eq!(list()["reminders"], expected);

    // `null` returns to the general reminder, even without a due time.
    set(&writer, json!({"task_ids": [11, undated], "minutes": null})).unwrap();
    assert_eq!(list()["reminders"], json!([expected[1]]));
    assert_eq!(stored_board(&host), before);
    assert!(host.changed.lock().unwrap().is_empty());

    let spec = OPERATIONS
        .iter()
        .find(|operation| operation.name == "task.reminder_set")
        .unwrap();
    let schema = (spec.input_schema)();
    assert!(schema["required"]
        .as_array()
        .unwrap()
        .contains(&json!("minutes")));
    // The schema offers exactly the accepted values, including `null`.
    let mut accepted = json!(crate::commands::notifications::REMINDER_MINUTES);
    accepted.as_array_mut().unwrap().push(json!(null));
    assert_eq!(schema["properties"]["minutes"]["enum"], accepted);
    assert_eq!(
        schema["properties"]["minutes"]["type"],
        json!(["integer", "null"])
    );
}

#[test]
fn task_search_filters_across_granted_boards() {
    let host = TestHost::new();
    let (board, other) = (host.board_id, host.other_board_id);
    let writer = context("writer", &[board, other], true);
    let create = |board_id: i64, arguments: serde_json::Value| {
        let mut arguments = arguments;
        arguments["board_id"] = board_id.into();
        call(&host, &writer, "task.create", arguments).unwrap()["task"]["id"]
            .as_i64()
            .unwrap()
    };
    let day = 24 * 60 * 60 * 1000u64;
    let now = crate::plugins::types::now() as u64;
    let urgent = create(
        other,
        json!({"column_id": 1, "title": "季度 urgent 🚨", "priority": "urgent",
               "labels": ["ops"], "due_time": now - day}),
    );
    let later = create(
        board,
        json!({"column_id": 1, "title": "Plan later", "priority": "low",
               "due_time": now + 3 * day, "blocked_by": [10]}),
    );
    let ids = |page: &serde_json::Value| {
        page["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|task| {
                (
                    task["board_id"].as_i64().unwrap(),
                    task["id"].as_i64().unwrap(),
                )
            })
            .collect::<Vec<_>>()
    };
    let search = |context: &OperationContext, arguments: serde_json::Value| {
        call(&host, context, "task.search", arguments)
    };

    // Every readable board, earliest due first, undated tasks last.
    let all = search(&writer, json!({})).unwrap();
    assert_eq!(
        ids(&all),
        vec![(other, urgent), (board, later), (board, 11), (board, 10)]
    );
    assert_eq!(all["tasks"][0]["column_id"], 1);
    assert_eq!(all["tasks"][0]["labels"][0], "ops");

    let found = |arguments| ids(&search(&writer, arguments).unwrap());
    assert_eq!(
        found(json!({"query": "季度"})),
        vec![(other, urgent), (board, 10)]
    );
    assert_eq!(
        found(json!({"priorities": ["urgent", "high"]})),
        vec![(other, urgent)]
    );
    assert_eq!(found(json!({"labels": ["ops"]})), vec![(other, urgent)]);
    assert_eq!(found(json!({"overdue": true})), vec![(other, urgent)]);
    assert_eq!(found(json!({"waiting": "waiting"})), vec![(board, later)]);
    assert_eq!(found(json!({"waiting": "waited_on"})), vec![(board, 10)]);
    assert_eq!(
        found(json!({"has_due": false})),
        vec![(board, 11), (board, 10)]
    );
    assert_eq!(
        found(json!({"due_from": now, "due_before": now + 7 * day})),
        vec![(board, later)]
    );
    assert_eq!(
        found(json!({"board_ids": [board], "sort": "priority"}))[0],
        (board, later)
    );
    assert_eq!(
        found(json!({"board_ids": [other, other]})),
        vec![(other, urgent)]
    );

    // Archived tasks are left out unless asked for.
    call(
        &host,
        &writer,
        "task.archive",
        json!({"board_id": board, "task_id": 11}),
    )
    .unwrap();
    assert!(!found(json!({})).contains(&(board, 11)));
    let archived = search(&writer, json!({"completion": ["archived"]})).unwrap();
    assert_eq!(ids(&archived), vec![(board, 11)]);
    assert_eq!(archived["tasks"][0]["archived"], true);
    assert!(archived["tasks"][0]["column_id"].is_null());

    let page = search(&writer, json!({"limit": 2})).unwrap();
    assert_eq!(page["next_offset"], 2);
    let rest = search(&writer, json!({"offset": 2, "limit": 2})).unwrap();
    assert_eq!(ids(&rest), vec![(board, 10)]);
    assert!(rest.get("next_offset").is_none());

    // A client sees only its granted boards and cannot name others.
    let reader = context("reader", &[board], false);
    assert!(ids(&search(&reader, json!({})).unwrap())
        .iter()
        .all(|(board_id, _)| *board_id == board));
    assert!(matches!(
        search(&reader, json!({"board_ids": [other]})),
        Err(OperationError::PermissionDenied)
    ));
    let everything = OperationContext::new(
        Caller::Mcp {
            client_id: "all".into(),
        },
        Grants {
            all_boards: true,
            boards: Default::default(),
            permissions: Permissions::default(),
        },
    );
    assert_eq!(
        domain(search(&everything, json!({"board_ids": [999]})).unwrap_err())["code"],
        "BOARD_NOT_FOUND"
    );

    for invalid in [
        json!({"completion": []}),
        json!({"limit": 0}),
        json!({"limit": 101}),
        json!({"priorities": ["critical"]}),
        json!({"labels": vec!["x"; 101]}),
        json!({"query": "x".repeat(4097)}),
        json!({"board_id": board}),
    ] {
        assert!(matches!(
            search(&writer, invalid),
            Err(OperationError::InvalidInput)
        ));
    }
}

#[test]
fn columns_take_sort_rules_and_still_accept_moved_tasks() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let board = host.board_id;
    let sort = |rules: serde_json::Value| {
        call(
            &host,
            &writer,
            "column.update",
            json!({"board_id": board, "column_id": 2, "sort_rules": rules}),
        )
    };
    let sorted = sort(json!([
        {"field": "priority", "direction": "desc"},
        {"field": "title", "direction": "asc"},
        {"field": "dependency", "direction": "asc"}
    ]))
    .unwrap();
    assert_eq!(sorted["column"]["sort_order"], "custom");
    assert_eq!(sorted["column"]["sort_rules"][0]["field"], "priority");
    assert_eq!(sorted["column"]["sort_rules"][1]["direction"], "asc");
    assert_eq!(sorted["column"]["sort_rules"][2]["field"], "dependency");
    // Only the given fields change.
    assert_eq!(sorted["column"]["name"], "Done");
    let due = sort(json!([{"field": "due_time", "direction": "asc"}])).unwrap();
    assert_eq!(due["column"]["sort_order"], "due_date_asc");
    let listed = call(&host, &writer, "column.list", json!({"board_id": board})).unwrap();
    assert_eq!(listed["columns"][1]["sort_rules"][0]["field"], "due_time");
    for invalid in [
        json!([{"field": "effort", "direction": "asc"}]),
        json!([{"field": "title", "direction": "asc"}, {"field": "title", "direction": "desc"}]),
        json!([
            {"field": "due_time", "direction": "asc"},
            {"field": "start_time", "direction": "asc"},
            {"field": "created_time", "direction": "asc"},
            {"field": "title", "direction": "asc"}
        ]),
    ] {
        assert!(matches!(sort(invalid), Err(OperationError::InvalidInput)));
    }
    assert_eq!(
        host.app.lock().unwrap().stored.columns[1].sort_order,
        ColumnSort::DueDateAsc
    );

    // Like a drag, a move into a sorted column keeps the given manual order.
    call(
        &host,
        &writer,
        "task.move",
        json!({"board_id": board, "task_id": 10, "column_id": 2}),
    )
    .unwrap();
    let moved = call(
        &host,
        &writer,
        "task.move",
        json!({"board_id": board, "task_id": 11, "column_id": 2, "before_task_id": 10}),
    )
    .unwrap();
    assert_eq!(moved["task"]["column_id"], 2);
    let ids: Vec<_> = host.app.lock().unwrap().stored.columns[1]
        .tasks
        .iter()
        .map(|task| task.id)
        .collect();
    assert_eq!(ids, vec![11, 10]);

    let manual = sort(json!([])).unwrap();
    assert_eq!(manual["column"]["sort_order"], "custom");
    assert!(manual["column"]["sort_rules"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn columns_update_only_given_fields_and_move_in_place() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let board = host.board_id;
    let updated = call(
        &host,
        &writer,
        "column.update",
        json!({"board_id": board, "column_id": 1, "color": "#ff0000"}),
    )
    .unwrap();
    assert_eq!(updated["column"]["name"], "待辦 😀");
    assert_eq!(updated["column"]["color"], "#ff0000");
    let renamed = call(
        &host,
        &writer,
        "column.update",
        json!({"board_id": board, "column_id": 1, "name": " Doing "}),
    )
    .unwrap();
    assert_eq!(renamed["column"]["name"], "Doing");
    assert_eq!(renamed["column"]["color"], "#ff0000");
    assert!(matches!(
        call(
            &host,
            &writer,
            "column.update",
            json!({"board_id": board, "column_id": 1, "name": " "}),
        ),
        Err(OperationError::InvalidInput)
    ));
    assert_eq!(
        domain(
            call(
                &host,
                &writer,
                "column.update",
                json!({"board_id": board, "column_id": 99, "name": "x"}),
            )
            .unwrap_err()
        )["code"],
        "COLUMN_NOT_FOUND"
    );

    let order = |value: serde_json::Value| {
        value["columns"]
            .as_array()
            .unwrap()
            .iter()
            .map(|column| column["id"].as_i64().unwrap())
            .collect::<Vec<_>>()
    };
    let moved = call(
        &host,
        &writer,
        "column.move",
        json!({"board_id": board, "column_id": 2, "before_column_id": 1}),
    )
    .unwrap();
    assert_eq!(order(moved), vec![2, 1]);
    let moved = call(
        &host,
        &writer,
        "column.move",
        json!({"board_id": board, "column_id": 2}),
    )
    .unwrap();
    assert_eq!(order(moved), vec![1, 2]);
    assert!(call(
        &host,
        &writer,
        "column.move",
        json!({"board_id": board, "column_id": 99}),
    )
    .is_err());
    // Tasks move with their column.
    let tasks = call(
        &host,
        &writer,
        "task.list",
        json!({"board_id": board, "column_id": 1}),
    )
    .unwrap();
    assert_eq!(tasks["tasks"].as_array().unwrap().len(), 2);
}

/// The failed item and its public code.
fn batch_error(result: Result<serde_json::Value, OperationError>) -> (usize, serde_json::Value) {
    match result.unwrap_err() {
        OperationError::BatchItem { index, error } => match *error {
            OperationError::InvalidInput => (index, json!("INVALID_ARGUMENT")),
            error => (index, domain(error)["code"].clone()),
        },
        other => panic!("expected a batch item error, got {other:?}"),
    }
}

fn stored_board(host: &TestHost) -> StoredData {
    let guard = host.app.lock().unwrap();
    guard.database.read_board_complete(host.board_id).unwrap()
}

#[test]
fn batches_create_linked_tasks_together_or_not_at_all() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let create = |context: &OperationContext, mut arguments: serde_json::Value| {
        arguments["board_id"] = json!(host.board_id);
        call(&host, context, "task.batch_create", arguments)
    };
    let project = json!({"idempotency_key": "project", "tasks": [
        {"column_id": 1, "title": "測試 🧪", "blocked_by": [10], "blocked_by_indexes": [1]},
        {"column_id": 1, "title": "開發", "labels": ["Dev"], "priority": "high",
         "items": [{"text": "API"}]},
        {"column_id": 2, "title": "Done already"},
    ]});
    let created = create(&writer, project.clone()).unwrap();
    let ids: Vec<i64> = serde_json::from_value(created["task_ids"].clone()).unwrap();
    assert_eq!(ids.len(), 3);
    assert_eq!(*host.changed.lock().unwrap(), vec![host.board_id]);
    let stored = stored_board(&host);
    let column =
        |index: usize| -> Vec<i64> { stored.columns[index].tasks.iter().map(|t| t.id).collect() };
    assert_eq!(column(0), vec![10, 11, ids[0], ids[1]]);
    assert_eq!(column(1), vec![ids[2]]);
    // A task may wait on a later one of the batch and on existing tasks.
    let first = &stored.columns[0].tasks[2];
    assert_eq!(first.blocked_by, vec![10, ids[1]]);
    assert!(first.created_time > 0);
    let second = &stored.columns[0].tasks[3];
    assert_eq!((second.labels[0].as_str(), second.items.len()), ("Dev", 1));

    // A retry returns the same tasks; the key cannot be reused for others.
    assert_eq!(create(&writer, project.clone()).unwrap(), created);
    let mut other = project;
    other["tasks"][0]["title"] = json!("Else");
    assert!(matches!(
        create(&writer, other),
        Err(OperationError::InvalidInput)
    ));

    let ok = json!({"column_id": 1, "title": "Fine"});
    let waits =
        |on: serde_json::Value| json!({"column_id": 1, "title": "W", "blocked_by_indexes": on});
    for (tasks, failed, code) in [
        (
            json!([ok, {"column_id": 1, "title": " "}]),
            1,
            "INVALID_ARGUMENT",
        ),
        (
            json!([ok, ok, {"column_id": 99, "title": "x"}]),
            2,
            "COLUMN_NOT_FOUND",
        ),
        (
            json!([ok, {"column_id": 1, "title": "x", "blocked_by": [999]}]),
            1,
            "INVALID_ARGUMENT",
        ),
        (json!([ok, waits(json!([2]))]), 1, "INVALID_ARGUMENT"),
        (json!([ok, waits(json!([1]))]), 1, "INVALID_ARGUMENT"),
        (json!([ok, waits(json!([0, 0]))]), 1, "INVALID_ARGUMENT"),
        // A cycle within the batch.
        (
            json!([waits(json!([1])), waits(json!([0]))]),
            1,
            "INVALID_ARGUMENT",
        ),
    ] {
        assert_eq!(
            batch_error(create(&writer, json!({"tasks": tasks}))),
            (failed, json!(code)),
            "{tasks}"
        );
    }
    for tasks in [
        json!([]),
        json!(vec![ok.clone(); 51]),
        json!([{"column_id": 1, "title": "x", "board_id": 1}]),
    ] {
        assert!(matches!(
            create(&writer, json!({"tasks": tasks})),
            Err(OperationError::InvalidInput)
        ));
    }
    let reader = context("reader", &[host.board_id], false);
    assert!(matches!(
        create(&reader, json!({"tasks": [ok]})),
        Err(OperationError::UnknownOperation)
    ));
    let elsewhere = context("elsewhere", &[host.other_board_id], true);
    assert!(matches!(
        create(&elsewhere, json!({"tasks": [ok]})),
        Err(OperationError::PermissionDenied)
    ));
    // Nothing of the failed batches was saved or announced.
    assert_eq!(stored_board(&host), stored);
    assert_eq!(host.changed.lock().unwrap().len(), 1);
    create(&writer, json!({"tasks": vec![ok; 50]})).unwrap();
}

#[test]
fn batches_update_each_task_together_or_not_at_all() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let update = |tasks: serde_json::Value| {
        call(
            &host,
            &writer,
            "task.batch_update",
            json!({"board_id": host.board_id, "tasks": tasks}),
        )
    };
    let due = 1_800_000_000_000_u64;
    let updated = update(json!([
        {"task_id": 11, "due_time": due, "labels": ["Later"], "blocked_by": [10]},
        {"task_id": 10, "priority": "urgent", "due_time": due},
    ]))
    .unwrap();
    assert_eq!(updated["task_ids"], json!([11, 10]));
    assert_eq!(*host.changed.lock().unwrap(), vec![host.board_id]);
    let stored = stored_board(&host);
    let [report, legacy] = &stored.columns[0].tasks[..] else {
        panic!("unexpected tasks");
    };
    assert_eq!(report.priority, Some(crate::models::TaskPriority::Urgent));
    assert_eq!(report.description, "季度報告");
    assert_eq!(legacy.labels, vec!["Later"]);
    assert_eq!(legacy.blocked_by, vec![10]);
    // The legacy creation time is kept and not read as a start.
    assert_eq!(legacy.created_time, 1_600_000_000_000);

    for (tasks, failed, code) in [
        (
            json!([{"task_id": 10, "title": "x"}, {"task_id": 999}]),
            1,
            "TASK_NOT_FOUND",
        ),
        (
            json!([{"task_id": 10, "title": "x"}, {"task_id": 10}]),
            1,
            "INVALID_ARGUMENT",
        ),
        (
            json!([{"task_id": 10, "title": "x"}, {"task_id": 11, "title": ""}]),
            1,
            "INVALID_ARGUMENT",
        ),
        (
            json!([{"task_id": 11, "title": "x"}, {"task_id": 10, "blocked_by": [11]}]),
            1,
            "INVALID_ARGUMENT",
        ),
    ] {
        assert_eq!(
            batch_error(update(tasks.clone())),
            (failed, json!(code)),
            "{tasks}"
        );
    }
    for tasks in [
        json!([]),
        json!(vec![json!({"task_id": 10}); 51]),
        json!([{"task_id": 10, "unknown": 1}]),
    ] {
        assert!(matches!(update(tasks), Err(OperationError::InvalidInput)));
    }
    assert_eq!(stored_board(&host), stored);
    // Unchanged tasks save nothing and notify no one.
    update(json!([{"task_id": 10}, {"task_id": 11, "blocked_by": [10]}])).unwrap();
    assert_eq!(host.changed.lock().unwrap().len(), 1);

    // Reversing a relationship works whichever task comes first; null clears.
    update(json!([
        {"task_id": 10, "blocked_by": [11], "due_time": null},
        {"task_id": 11, "blocked_by": []},
    ]))
    .unwrap();
    let stored = stored_board(&host);
    assert_eq!(stored.columns[0].tasks[0].blocked_by, vec![11]);
    assert_eq!(stored.columns[0].tasks[0].due_time, None);
    assert!(stored.columns[0].tasks[1].blocked_by.is_empty());
}

#[test]
fn idempotency_keys_return_the_first_task_for_the_same_caller() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let create = |context: &OperationContext, title: &str| {
        call(
            &host,
            context,
            "task.create",
            json!({"board_id": host.board_id, "column_id": 2, "title": title,
                   "idempotency_key": "retry-1"}),
        )
    };
    let first = create(&writer, "Once").unwrap();
    let retried = create(&writer, "Once").unwrap();
    assert_eq!(first["task"]["id"], retried["task"]["id"]);
    // A reused key with other arguments is a client error, not a second task.
    assert!(matches!(
        create(&writer, "Different"),
        Err(OperationError::InvalidInput)
    ));
    // Keys are scoped to the caller.
    let other = context("other", &[host.board_id], true);
    assert_ne!(
        create(&other, "Once").unwrap()["task"]["id"],
        first["task"]["id"]
    );
    let stored = host
        .app
        .lock()
        .unwrap()
        .database
        .read_board_complete(host.board_id)
        .unwrap();
    assert_eq!(
        stored.columns[1]
            .tasks
            .iter()
            .filter(|task| task.title == "Once")
            .count(),
        2
    );

    // A retry after archiving returns the archived task.
    let id = first["task"]["id"].as_i64().unwrap();
    call(
        &host,
        &writer,
        "task.archive",
        json!({"board_id": host.board_id, "task_id": id}),
    )
    .unwrap();
    let archived = create(&writer, "Once").unwrap();
    assert_eq!(archived["task"]["id"], id);
    assert_eq!(archived["task"]["archived"], true);

    for key in ["", &"k".repeat(129), "a\nb"] {
        assert!(matches!(
            call(
                &host,
                &writer,
                "task.create",
                json!({"board_id": host.board_id, "column_id": 2, "title": "x",
                       "idempotency_key": key}),
            ),
            Err(OperationError::InvalidInput)
        ));
    }
}

#[test]
fn idempotency_keys_return_the_first_column_per_tool() {
    let host = TestHost::new();
    let writer = context("writer", &[host.board_id], true);
    let create = |name: &str| {
        call(
            &host,
            &writer,
            "column.create",
            json!({"board_id": host.board_id, "name": name, "idempotency_key": "retry-1"}),
        )
    };
    let first = create("Review").unwrap();
    let id = first["column"]["id"].as_i64().unwrap();
    // A retry sees the column as it is now.
    call(
        &host,
        &writer,
        "column.update",
        json!({"board_id": host.board_id, "column_id": id, "name": "Renamed"}),
    )
    .unwrap();
    let retried = create("Review").unwrap();
    assert_eq!(retried["column"]["id"], id);
    assert_eq!(retried["column"]["name"], "Renamed");
    assert!(matches!(
        create("Different"),
        Err(OperationError::InvalidInput)
    ));
    // The same key with another tool is independent.
    call(
        &host,
        &writer,
        "task.create",
        json!({"board_id": host.board_id, "column_id": 2, "title": "Task",
               "idempotency_key": "retry-1"}),
    )
    .unwrap();
    let columns = host.app.lock().unwrap().stored.columns.clone();
    assert_eq!(
        columns
            .iter()
            .filter(|column| column.name == "Renamed" || column.name == "Review")
            .count(),
        1
    );
}

#[test]
fn task_pages_report_the_next_offset() {
    let host = TestHost::new();
    let reader = context("reader", &[host.board_id], false);
    let page = |offset: u32, limit: u32| {
        call(
            &host,
            &reader,
            "task.list",
            json!({"board_id": host.board_id, "offset": offset, "limit": limit}),
        )
        .unwrap()
    };
    let first = page(0, 1);
    assert_eq!(first["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(first["next_offset"], 1);
    let last = page(1, 1);
    assert_eq!(last["tasks"].as_array().unwrap().len(), 1);
    assert!(last.get("next_offset").is_none());
    assert!(page(0, 2).get("next_offset").is_none());
    assert!(page(2, 1)["tasks"].as_array().unwrap().is_empty());
    // The largest page still reports a following one.
    let filled = context("writer", &[host.board_id], true);
    for index in 0..100 {
        call(
            &host,
            &filled,
            "task.create",
            json!({"board_id": host.board_id, "column_id": 2, "title": format!("Task {index}")}),
        )
        .unwrap();
    }
    let full = page(0, 100);
    assert_eq!(full["tasks"].as_array().unwrap().len(), 100);
    assert_eq!(full["next_offset"], 100);
}
