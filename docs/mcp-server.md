# MCP server

Cardbe can run a [Model Context Protocol](https://modelcontextprotocol.io) server inside the desktop app, so AI tools on the same computer can read and update boards. It is off by default, listens only on `127.0.0.1`, and accepts only apps that you add in Settings, each with its own access token and board permissions.

The server is part of the Cardbe process; there is no separate executable or sidecar. It supports the Streamable HTTP transport with `initialize`, `tools/list`, and `tools/call`. Resources, prompts, sampling, elicitation, and an MCP client are not implemented.

## Turning it on

1. Open **Settings → Preferences…** (`Ctrl+,`) and select **MCP**.
2. Turn on **Enable MCP server**. The server starts immediately and the status shows **Running**.
3. Optional: under **Advanced**, change **Port** (default `8765`, allowed `1024`–`65535`) and select **Apply**. A running server restarts on the new port.
4. Optional: under **Advanced**, select **Start when Cardbe opens**. Otherwise an enabled server starts only when you turn it on or select **Start**.

If the port is already in use, Cardbe shows an error and keeps the setting; choose another port or free it, then select **Start**. Other Cardbe features keep working when the server cannot start or stops unexpectedly (status **Stopped unexpectedly**).

Development instances started with `CARDBE_DEV_PORT` default to `8765 + (CARDBE_DEV_PORT - 1420)` so that instances from one checkout do not collide. Settings are stored per data directory.

## Adding an app and getting its token

1. Under **Apps**, select **Add app**.
2. Enter a name and choose the boards it may access: **All boards** (the default, which also covers boards added later) or only the boards you select. Then choose what it may change under **Allowed changes**; with nothing selected the app is read-only. See [Permissions](#permissions).
3. Select **Add**. The dialog shows the app's connection settings: the server address, the `Authorization` header with the token, and a `mcpServers` configuration, each with a copy button.

Tokens are saved in the operating system's secure storage (Windows Credential Manager, macOS Keychain, or the Secret Service on Linux) so you can open **Connection settings** again from the app's menu. When secure storage is unavailable, the token is shown only once; copy it before closing the dialog.

The **Recent calls** list in the MCP tab shows the last 200 tool calls since Cardbe started: time, app, tool, board, result and duration. Arguments and results are not recorded, and the list is not saved.

To revoke access, use **Regenerate token** (the old token stops working on the next request) or **Remove app**. Changing an app's boards or permissions applies to its next request without restarting the server.

### Permissions

| Permission       | Allows                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Tasks**        | Create, edit, check off checklist items, complete, reopen, move, transfer to other boards, archive and restore, and set reminders on this device |
| **Today's plan** | Add, reorder and remove tasks in the daily plan                                                                                                  |
| **Columns**      | Add, edit and move columns                                                                                                                       |
| **Boards**       | Rename boards this device owns and, with access to **All boards**, add boards                                                                    |

Permissions apply to every board the app may access. Tools without their permission are not listed and cannot be called. Many clients load the tool list only once, so start a new conversation or reconnect after changing permissions.

Apps that were allowed to make changes before these permissions existed keep **Tasks** and **Columns**; **Today's plan** and **Boards** stay off until you select them.

## Connecting a client

The server address is shown in Settings, by default:

```text
http://127.0.0.1:8765/mcp
```

Every request must carry `Authorization: Bearer <token>`. Configuration formats differ between clients and change over time; check your client's documentation if an example below does not match your version.

**Claude Code** (command line):

```sh
claude mcp add --transport http cardbe http://127.0.0.1:8765/mcp --header "Authorization: Bearer <token>"
```

**Claude Code project file** (`.mcp.json`). This is also the configuration shown in **Connection settings**:

```json
{
  "mcpServers": {
    "cardbe": {
      "type": "http",
      "url": "http://127.0.0.1:8765/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Cursor** (`~/.cursor/mcp.json`): the same `mcpServers` entry; Cursor infers the transport from `url`.

**VS Code** (`.vscode/mcp.json`), prompting for the token instead of storing it in the file:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "cardbe-token",
      "description": "Cardbe MCP token",
      "password": true
    }
  ],
  "servers": {
    "cardbe": {
      "type": "http",
      "url": "http://127.0.0.1:8765/mcp",
      "headers": { "Authorization": "Bearer ${input:cardbe-token}" }
    }
  }
}
```

Clients that only launch local stdio servers (for example, Claude Desktop's configuration file) need a bridge such as [`mcp-remote`](https://www.npmjs.com/package/mcp-remote): `npx mcp-remote http://127.0.0.1:8765/mcp --header "Authorization: Bearer <token>"`. Bridges are third-party software and are not tested with Cardbe.

Do not commit configuration files that contain a token.

## Tools

| Tool                 | Permission   | Description                                                                       |
| -------------------- | ------------ | --------------------------------------------------------------------------------- |
| `board_list`         | Read         | Boards the app may access, with this device's role on each                        |
| `board_create`       | Boards       | Create an empty board (only for apps with access to all boards)                   |
| `board_rename`       | Boards       | Rename a board this device owns                                                   |
| `column_list`        | Read         | A board's columns in display order                                                |
| `column_create`      | Columns      | Add a custom-ordered column at the end or before another column                   |
| `column_update`      | Columns      | Rename, recolor, or re-sort a column, or make it the done column                  |
| `column_move`        | Columns      | Move a column before another column or to the end                                 |
| `label_list`         | Read         | Labels of a board's active tasks with their task counts, most recently used first |
| `task_list`          | Read         | Search or page through tasks (`active`, `archived`, `all`, ...)                   |
| `task_search`        | Read         | Search tasks across boards with completion, priority, label, ...                  |
| `task_get`           | Read         | One task with its description and checklist                                       |
| `task_create`        | Tasks        | Create a task at the end of a column                                              |
| `task_update`        | Tasks        | Change fields of an active task; `null` clears optional fields                    |
| `task_batch_create`  | Tasks        | Create up to 50 tasks on one board, which may wait on each other                  |
| `task_batch_update`  | Tasks        | Change fields of up to 50 active tasks of one board                               |
| `task_check_item`    | Tasks        | Check or uncheck one checklist item                                               |
| `task_move`          | Tasks        | Move a task to a position in a column                                             |
| `task_transfer`      | Tasks        | Move a task to a column on another board, where it gets a new ID                  |
| `task_archive`       | Tasks        | Archive a task; a recurring task not yet done continues with the next occurrence  |
| `task_restore`       | Tasks        | Restore an archived task to a column                                              |
| `task_complete`      | Tasks        | Move a task to the done column, or archive it if there is none                    |
| `task_reopen`        | Tasks        | Move a done or archived task back to another column                               |
| `task_reminder_list` | Read         | Open tasks of a board with their own reminder, and the general reminder           |
| `task_reminder_set`  | Tasks        | Set or clear the reminder of up to 50 active tasks                                |
| `daily_plan_get`     | Read         | Tasks in the daily plan, in planned order                                         |
| `daily_plan_add`     | Today's plan | Add tasks of one board to the end of the daily plan                               |
| `daily_plan_set`     | Today's plan | Reorder the daily plan or remove tasks from it by replacing it                    |

Times are Unix epoch milliseconds. On each board, `writable` tells whether the app may change its tasks, columns or name given its permissions and this device's role. `board_list` also returns `hidden_board_count`, the number of boards the app was not granted, so a client can tell that boards exist without seeing their names. `task_list` and `task_search` pages hold up to `limit` tasks (1 to 100, default 50) and include `next_offset` while more tasks follow; it is absent on the last page. `task_search` covers every board the app may read, or the granted `board_ids` it names, and combines `query` with `completion` (`open`, `done`, `archived`; open and done by default), `overdue`, `priorities` (`none` for tasks without one), `labels` (any of them), `waiting` (`waiting`, `not_waiting`, `waited_on`), `recurring`, `has_due`, and a `due_from`/`due_before` range; `sort` is `due` (default), `priority`, `created`, `title`, `column` or `archived`. `task_create`, `task_batch_create`, `column_create` and `board_create` accept an optional `idempotency_key` (1 to 128 bytes): retrying with the same key and arguments returns what the first call created (as it is now) instead of a duplicate, and the same key with other arguments is rejected. Keys belong to the app and tool that used them and are kept in memory for a day; they do not survive a restart. There is no delete tool: archive tasks instead, and `task_restore` brings them back. Tools that make changes are listed only for apps with their permission. Input and output JSON Schemas come from the Rust types and are returned by `tools/list`.

Columns report `sort_rules`, the display order (up to three distinct fields among `due_time`, `start_time`, `created_time`, `title`, `checklist_progress`, `priority` and `dependency`, each `asc` or `desc`, most significant first, after pinned tasks; `dependency` ranks tasks by how many open tasks they wait on in sequence, so `asc` lists tasks before those waiting on them, even across columns); `column_update` replaces them and `[]` restores the manual order. `sort_order` summarizes them for older clients. Like a drag in the app, `task_move` also works on sorted columns: the position sets the manual order kept beneath the sort.

Tasks carry an optional `priority` (`low`, `medium`, `high`, `urgent`). Completion follows position: a board has at most one done column (`done` on columns), tasks in it are completed, and their read-only `completed_time` records when they entered it. Moving a task there with `task_move` completes it just like `task_complete`. `blocked_by` lists tasks of the same board that a task waits on; only those still open block it, and writes reject the task itself, unknown tasks, more than 50 tasks, and cycles.

`board_create` is listed only for apps with the **Boards** permission and access to **All boards**, since an app limited to selected boards could not reach the new one. The board starts without columns and is not opened. `board_rename` needs this device to own the board; editors of a shared board are rejected. Boards cannot be deleted through MCP.

`task_batch_create` and `task_batch_update` take 1 to 50 `tasks` of one board and save all of them or none. When a task is rejected, the error includes its zero-based position in `tasks`, as in `{"code":"TASK_NOT_FOUND","index":1}`; arguments that do not match the input schema, or the wrong number of tasks, fail without an `index`. Both return only `task_ids`, in the given order, so large batches stay small; read details with `task_get`. In `task_batch_create` each task names its own column and can wait on others of the batch, earlier or later, with `blocked_by_indexes` (their positions in `tasks`) besides existing tasks in `blocked_by`. In `task_batch_update` each task lists its own changes, with the same fields and rules as `task_update`, and may appear only once; waiting relationships are checked against the result of the whole batch. Neither can be undone in Cardbe.

`task_transfer` needs access to both boards, and neither may be a read-only shared board. The task keeps its content but gets a new ID, returned in the result, and its waiting relationships and daily plan entry do not follow it. Cardbe cannot undo the move; transfer the task back instead.

`task_check_item` sets one checklist item by its `id` and leaves the others alone, unlike `items` in `task_update`, which replaces the whole checklist; an unknown item is rejected with `INVALID_ARGUMENT`.

Reminders belong to this device: they are not synchronized, do not enter Undo, and also work for tasks of read-only shared boards. `task_reminder_list` returns the board's open tasks with their own reminder, `general_minutes` for all others, and `notifications_enabled`; while notifications are off in Settings, or for tasks in a column with muted notifications, no reminder appears. `task_reminder_set` gives all `task_ids` (1 to 50) the same `minutes` before the due time: `5`, `15`, `30`, `60` or `1440`, `0` to notify only when due, or `null` to return to the general reminder. `minutes` cannot be left out. Tasks need a due time unless the reminder is cleared; if one is rejected none are changed, and the error includes its `index`. General notification settings cannot be changed through MCP.

The daily plan is a list on this device that spans boards and is not synchronized. `daily_plan_get` returns planned tasks from granted boards and counts the others in `hidden_task_count`; archived and deleted tasks are left out. `daily_plan_add` skips tasks already planned and adds nothing if any task is missing or the plan would exceed 100 tasks (`DAILY_PLAN_FULL`). `daily_plan_set` replaces the plan with `tasks` (`board_id` and `task_id` pairs, possibly from several boards) in the given order and returns the result: tasks left out are removed from the plan only, duplicates are rejected, and the same limit applies. Planned tasks on boards the app was not granted keep their places and cannot be removed. Both need the **Today's plan** permission, not **Tasks**, and also accept tasks of read-only shared boards, since they change neither the boards nor Undo.

## Security and permissions

- The server binds only to `127.0.0.1`; there is no setting for other interfaces.
- Every request needs a valid Bearer token. Cardbe stores only the token's SHA-256 digest in its database and compares digests in constant time. Tokens are never written to logs.
- `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, and a request with an `Origin` header must come from that same address. This blocks DNS rebinding and web pages in a browser.
- The caller's identity comes from the token, never from request data. Each app sees and changes only its granted boards (with **All boards**, every board on this device, checked on each request); each tool that makes changes additionally needs its permission, and read-only shared boards reject every change to the board (their tasks can still be added to the local daily plan).
- Tools expose only the operations listed above. There is no access to SQL, files, shell commands, settings, sharing, or plugins.
- Changes made through MCP are saved and synchronized like other local edits, but they do not enter Undo. As with plugin changes, the open board's Undo history is cleared after an MCP change so Undo cannot overwrite it.
- Errors return stable codes such as `{"code":"TASK_NOT_FOUND"}`. Internal details stay in the Cardbe log after redaction.

Localhost is not fully trusted: any program running as your user can reach the port. The token is what limits access, so treat it like a password.

## Developer notes

### Architecture

```text
MCP client ─ HTTP ─▶ src-tauri/src/mcp/server.rs   authentication, Host/Origin checks, rmcp handler
                              │
                              ▼
                     src-tauri/src/operations/       registry, dispatcher, grants, DTOs
                     ├── handlers.rs                 one type per operation
                     ├── columns.rs, tasks.rs ◀──── plugin changesets (plugins/board.rs::prepare)
                     └── board_write.rs              storage::persist_local_board_change ◀── plugin commits
                              │
                              ▼
                     board_mutations.rs, commands/archive.rs, storage.rs (SQLite, Loro, sync state)
```

- **Registry and dispatcher** (`operations/mod.rs`): every operation implements the `Operation` trait with a name, description, required `Access`, typed `Input`/`Output` (deserialized with `deny_unknown_fields`, schemas from `schemars`), the board to authorize, and a handler. `OPERATIONS` lists them; `visible()` filters by grants and `dispatch()` deserializes, authorizes, and runs.
- **Plugins** keep their WIT API and changeset model. Their reads use the same `plugins::board::Reader` as the read operations; their create/update/move operations use the same validated functions in `operations/tasks.rs`; their commits use the same `storage::persist_local_board_change`. No WIT or `plugin-api` change was needed.
- **Tauri commands** for the open board keep their own entry points (with Undo and stale-board checks) and share the mutation functions in `board_mutations.rs` and `commands/archive.rs`.
- **Lifecycle** (`mcp/server.rs`): `McpServer` is the single owner of the listener, its cancellation token, and the authorized-client snapshot. `start` is synchronous and idempotent; `stop` cancels and waits up to five seconds. The server runs on Tauri's async runtime, and operations run in blocking workers.
- **Settings** live in `cardbe_global_metadata` under `mcp_server` (`mcp/config.rs`), outside `Settings`, backups, board synchronization, and Undo.

### Adding an operation

1. Add input and output types in `operations/handlers.rs` (inputs with `#[serde(deny_unknown_fields)]`; output types in `operations/dto.rs` must be JSON objects).
2. Implement `Operation`: choose the `Access` (`Read`, or the permission it needs: `Tasks`, `DailyPlan`, `Columns` or `Boards`), return the target board from `board()`, and call existing services. Reads use `Reader`; writes use `board_write::commit`, which validates the role, persists, installs the change into the open board, and emits `cardbe:data-changed`.
3. Add it to `OPERATIONS`. It then appears in `tools/list` (dots become underscores, so `task.create` is `task_create`) for every app whose grants allow it; no MCP adapter changes are needed.
4. If plugins need the same capability, put the validated mutation in `operations/tasks.rs` (or reuse one) and call it from both the handler and `plugins/board.rs`. Exposing it to guests requires a reviewed change in the `cardbe-plugin-api` repository first.
5. Extend `operations/tests.rs` and, for protocol behavior, `mcp/server/tests.rs`. Both use isolated temporary databases.

### Tests

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- operations:: mcp::
```

The MCP tests start real servers on port `0` and never touch user data or the OS keyring.

### Known limitations

- Only local connections and Bearer tokens are supported; there is no OAuth or remote access.
- Tool descriptions are English, as they are read by AI models rather than shown in Cardbe.
- Running operations are not cancelled when a client disconnects.
- Writes do not ask for confirmation in Cardbe; the app's permissions are the approval.
