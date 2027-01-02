import { getLocale } from "#lib/i18n/index.js";
import { m } from "#lib/paraglide/messages.js";

/** Changes an app may make; none makes it read-only. */
export interface McpPermissions {
  tasks: boolean;
  daily_plan: boolean;
  columns: boolean;
  boards: boolean;
}

/** In display order. */
export const MCP_PERMISSIONS = [
  {
    key: "tasks",
    label: m.mcp_permission_tasks,
    hint: m.mcp_permission_tasks_hint,
  },
  {
    key: "daily_plan",
    label: m.daily_plan_title,
    hint: m.mcp_permission_daily_plan_hint,
  },
  {
    key: "columns",
    label: m.mcp_permission_columns,
    hint: m.mcp_permission_columns_hint,
  },
  {
    key: "boards",
    label: m.mcp_permission_boards,
    hint: m.mcp_permission_boards_hint,
  },
] as const satisfies readonly {
  key: keyof McpPermissions;
  label: () => string;
  hint: () => string;
}[];

export function permissions_label(permissions: McpPermissions): string {
  const granted = MCP_PERMISSIONS.filter(({ key }) => permissions[key]);
  return granted.length === 0
    ? m.mcp_client_access_read()
    : new Intl.ListFormat(getLocale(), { type: "conjunction" }).format(
        granted.map(({ label }) => label()),
      );
}

export interface McpClient {
  id: string;
  name: string;
  /** Includes boards added later; `boards` is then empty. */
  all_boards: boolean;
  boards: number[];
  permissions: McpPermissions;
  created_at: number;
}

/** One recorded tool call; arguments and results are not kept. */
export interface McpActivity {
  at: number;
  client_id: string;
  tool: string;
  board_id: number | null;
  /** Public command error code; null when the call succeeded. */
  error: string | null;
  duration_ms: number;
}

export interface McpServer {
  enabled: boolean;
  auto_start: boolean;
  port: number;
  endpoint: string;
  status: "stopped" | "running" | "failed";
  clients: McpClient[];
}

export interface McpClientToken {
  server: McpServer;
  client_id: string;
  token: string;
  token_saved: boolean;
}

/** Matches the backend: unprivileged ports only. */
export function valid_port(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

/** `mcpServers` entry for clients that accept HTTP servers with headers. */
export function client_configuration(endpoint: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        cardbe: {
          type: "http",
          url: endpoint,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}
