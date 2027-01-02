//! Shared operation layer for external callers. The MCP server lists and runs
//! operations through this registry; plugin changesets apply the same
//! validated column and task mutations (`columns`, `tasks`) and persistence (`board_write`).
pub(crate) mod board_write;
pub(crate) mod columns;
pub(crate) mod dto;
mod handlers;
pub mod idempotency;
pub(crate) mod tasks;

use crate::{errors::DomainError, state::SharedAppData};
use schemars::JsonSchema;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    collections::BTreeSet,
    sync::atomic::{AtomicU64, Ordering},
};
use tauri::{Emitter, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    Read,
    Tasks,
    DailyPlan,
    Columns,
    Boards,
}

/// Kinds of changes a caller may make to its granted boards, or to planned
/// tasks of those boards. Without any, the caller is read-only.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default)]
pub struct Permissions {
    pub tasks: bool,
    pub daily_plan: bool,
    pub columns: bool,
    pub boards: bool,
}

impl Permissions {
    fn allows(self, access: Access) -> bool {
        match access {
            Access::Read => true,
            Access::Tasks => self.tasks,
            Access::DailyPlan => self.daily_plan,
            Access::Columns => self.columns,
            Access::Boards => self.boards,
        }
    }
}

/// Established by the caller's adapter after authentication; never taken from
/// operation arguments.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Caller {
    Mcp { client_id: String },
}

/// Boards the caller may read, and which changes it may make to them.
/// `all_boards` covers boards created later, checked on every call.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Grants {
    pub all_boards: bool,
    pub boards: BTreeSet<i64>,
    pub permissions: Permissions,
}

impl Grants {
    pub fn allows(&self, board_id: i64, access: Access) -> bool {
        (self.all_boards || self.boards.contains(&board_id)) && self.permissions.allows(access)
    }
    fn exposes(&self, access: Access) -> bool {
        (self.all_boards || !self.boards.is_empty()) && self.permissions.allows(access)
    }
}

pub struct OperationContext {
    pub caller: Caller,
    pub grants: Grants,
    /// Correlates diagnostics for one call; carries no caller data.
    pub operation_id: u64,
}

impl OperationContext {
    pub fn new(caller: Caller, grants: Grants) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Self {
            caller,
            grants,
            operation_id: NEXT.fetch_add(1, Ordering::Relaxed),
        }
    }
}

/// Application services available to handlers, so adapters and tests can
/// supply their own state and change notifications.
pub trait OperationHost: Send + Sync {
    fn app_data(&self) -> Result<&SharedAppData, DomainError>;
    fn creations(&self) -> Result<&idempotency::Creations, DomainError>;
    fn board_changed(&self, board_id: i64);
    /// A board was created or renamed; its tasks are unchanged.
    fn board_list_changed(&self, board_id: i64);
    fn daily_plan_changed(&self);
}

impl OperationHost for tauri::AppHandle {
    fn app_data(&self) -> Result<&SharedAppData, DomainError> {
        self.try_state::<SharedAppData>()
            .map(|state| state.inner())
            .ok_or_else(|| "Application data unavailable".into())
    }
    fn creations(&self) -> Result<&idempotency::Creations, DomainError> {
        self.try_state::<idempotency::Creations>()
            .map(|state| state.inner())
            .ok_or_else(|| "Idempotency keys unavailable".into())
    }
    fn board_changed(&self, board_id: i64) {
        let _ = self.emit(
            "cardbe:data-changed",
            serde_json::json!({"kind":"task","boardId":board_id}),
        );
    }
    fn board_list_changed(&self, board_id: i64) {
        let _ = self.emit(
            "cardbe:data-changed",
            serde_json::json!({"kind":"board","boardId":board_id}),
        );
    }
    fn daily_plan_changed(&self) {
        crate::commands::daily_plan::announce(self);
    }
}

#[derive(Debug)]
pub enum OperationError {
    UnknownOperation,
    InvalidInput,
    PermissionDenied,
    Domain(DomainError),
    /// One item of a batch failed and nothing was saved.
    BatchItem {
        index: usize,
        error: Box<OperationError>,
    },
}

impl From<DomainError> for OperationError {
    fn from(error: DomainError) -> Self {
        match error {
            DomainError::InvalidArgument => Self::InvalidInput,
            DomainError::PermissionDenied => Self::PermissionDenied,
            DomainError::BatchItem { index, source } => Self::BatchItem {
                index,
                error: Box::new((*source).into()),
            },
            error => Self::Domain(error),
        }
    }
}

pub(crate) trait Operation {
    const NAME: &'static str;
    const DESCRIPTION: &'static str;
    const ACCESS: Access;
    /// Whether the operation needs a grant for all boards, because its result
    /// would be out of reach for clients limited to selected boards.
    const ALL_BOARDS: bool = false;
    type Input: DeserializeOwned + JsonSchema;
    type Output: Serialize + JsonSchema;
    /// The board checked against the caller's grants before the handler runs;
    /// `None` only for operations that filter boards themselves.
    fn board(input: &Self::Input) -> Option<i64>;
    fn run(
        host: &dyn OperationHost,
        context: &OperationContext,
        input: Self::Input,
    ) -> Result<Self::Output, DomainError>;
}

pub struct OperationSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub access: Access,
    pub all_boards: bool,
    pub input_schema: fn() -> Map<String, Value>,
    pub output_schema: fn() -> Map<String, Value>,
    execute: fn(&dyn OperationHost, &OperationContext, Value) -> Result<Value, OperationError>,
}

const fn spec<O: Operation>() -> OperationSpec {
    OperationSpec {
        name: O::NAME,
        description: O::DESCRIPTION,
        access: O::ACCESS,
        all_boards: O::ALL_BOARDS,
        input_schema: schema::<O::Input>,
        output_schema: schema::<O::Output>,
        execute: execute::<O>,
    }
}

/// JSON Schema 2020-12, as MCP tool definitions expect.
fn schema<T: JsonSchema>() -> Map<String, Value> {
    let schema = schemars::generate::SchemaSettings::draft2020_12()
        .into_generator()
        .into_root_schema_for::<T>();
    match serde_json::to_value(schema) {
        Ok(Value::Object(object)) => object,
        _ => Map::new(),
    }
}

fn execute<O: Operation>(
    host: &dyn OperationHost,
    context: &OperationContext,
    arguments: Value,
) -> Result<Value, OperationError> {
    let input: O::Input =
        serde_json::from_value(arguments).map_err(|_| OperationError::InvalidInput)?;
    if O::board(&input).is_some_and(|board| !context.grants.allows(board, O::ACCESS)) {
        return Err(OperationError::PermissionDenied);
    }
    let output = O::run(host, context, input)?;
    serde_json::to_value(output).map_err(|error| DomainError::Internal(error.to_string()).into())
}

pub static OPERATIONS: [OperationSpec; 27] = [
    spec::<handlers::ListBoards>(),
    spec::<handlers::CreateBoard>(),
    spec::<handlers::RenameBoard>(),
    spec::<handlers::ListColumns>(),
    spec::<handlers::CreateColumn>(),
    spec::<handlers::UpdateColumn>(),
    spec::<handlers::MoveColumn>(),
    spec::<handlers::ListLabels>(),
    spec::<handlers::ListTasks>(),
    spec::<handlers::SearchTasks>(),
    spec::<handlers::GetTask>(),
    spec::<handlers::CreateTask>(),
    spec::<handlers::UpdateTask>(),
    spec::<handlers::BatchCreateTasks>(),
    spec::<handlers::BatchUpdateTasks>(),
    spec::<handlers::CheckTaskItem>(),
    spec::<handlers::MoveTask>(),
    spec::<handlers::TransferTask>(),
    spec::<handlers::ArchiveTask>(),
    spec::<handlers::RestoreTask>(),
    spec::<handlers::CompleteTask>(),
    spec::<handlers::ReopenTask>(),
    spec::<handlers::ListTaskReminders>(),
    spec::<handlers::SetTaskReminders>(),
    spec::<handlers::GetDailyPlan>(),
    spec::<handlers::AddToDailyPlan>(),
    spec::<handlers::SetDailyPlan>(),
];

/// Operations the caller's grants allow, so others are never advertised.
pub fn visible(grants: &Grants) -> impl Iterator<Item = &'static OperationSpec> + '_ {
    OPERATIONS.iter().filter(|operation| {
        grants.exposes(operation.access) && (grants.all_boards || !operation.all_boards)
    })
}

pub fn dispatch(
    host: &dyn OperationHost,
    context: &OperationContext,
    name: &str,
    arguments: Value,
) -> Result<Value, OperationError> {
    let operation = visible(&context.grants)
        .find(|operation| operation.name == name)
        .ok_or(OperationError::UnknownOperation)?;
    (operation.execute)(host, context, arguments)
}

#[cfg(test)]
pub(crate) mod tests;
