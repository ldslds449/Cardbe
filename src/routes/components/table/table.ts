import { m } from "#lib/paraglide/messages.js";

import type { Archive } from "../../type/archive.svelte";
import {
  done_column,
  type Column,
  type SortField,
  type SortRule,
} from "../../type/column.svelte";
import {
  priority_label,
  TASK_PRIORITIES,
  type Task,
} from "../../type/task.svelte";
import { sorted_column_tasks } from "../../utils/column-sort";
import { day_number, is_valid_date_range } from "../../utils/task-date-range";
import { task_matches_search } from "../calendar/calendar";
import {
  DUE_BUCKETS,
  due_bucket,
  due_bucket_label,
} from "../focus/focus-groups";

export interface TableColumn {
  id: string;
  /** Pixels; the title also takes any space left over. */
  width: number;
  /** Shared with column sorting; columns without one cannot be sorted. */
  sort_field?: SortField;
  /** Hidden until the user chooses to show it. */
  optional?: boolean;
}

export const TABLE_COLUMNS = [
  { id: "title", width: 240, sort_field: "title" },
  { id: "column", width: 120 },
  { id: "priority", width: 104, sort_field: "priority" },
  { id: "due_time", width: 160, sort_field: "due_time" },
  { id: "start_time", width: 160, sort_field: "start_time" },
  { id: "duration", width: 96 },
  { id: "labels", width: 176 },
  { id: "checklist", width: 128, sort_field: "checklist_progress" },
  { id: "waiting", width: 112, sort_field: "dependency" },
  { id: "recurrence", width: 144, optional: true },
  {
    id: "created_time",
    width: 160,
    sort_field: "created_time",
    optional: true,
  },
  { id: "completed_time", width: 160, optional: true },
] as const satisfies readonly TableColumn[];

export type TableColumnId = (typeof TABLE_COLUMNS)[number]["id"];

export const TABLE_COLUMN_WIDTH_LIMITS = { min: 72, max: 2000 };

export type TableColumnWidths = Partial<Record<TableColumnId, number>>;

/** Stored widths of resized columns, without unknown or out-of-range ones. */
export function parse_column_widths(stored: string | null): TableColumnWidths {
  const widths: TableColumnWidths = {};
  try {
    const parsed: unknown = JSON.parse(stored ?? "null");
    if (parsed && typeof parsed === "object") {
      for (const { id } of TABLE_COLUMNS) {
        const width = (parsed as Record<string, unknown>)[id];
        if (
          typeof width === "number" &&
          width >= TABLE_COLUMN_WIDTH_LIMITS.min &&
          width <= TABLE_COLUMN_WIDTH_LIMITS.max
        ) {
          widths[id] = width;
        }
      }
    }
  } catch {
    // Corrupt storage starts over with the default widths.
  }
  return widths;
}

export const DEFAULT_HIDDEN_COLUMNS: TableColumnId[] = TABLE_COLUMNS.filter(
  (column: TableColumn) => column.optional,
).map((column) => column.id);

/**
 * Stored hidden columns; the defaults when nothing valid is stored. The title
 * always shows, and unknown columns are dropped.
 */
export function parse_hidden_columns(stored: string | null): TableColumnId[] {
  try {
    const parsed: unknown = JSON.parse(stored ?? "null");
    if (Array.isArray(parsed)) {
      return TABLE_COLUMNS.map((column) => column.id).filter(
        (id) => id !== "title" && parsed.includes(id),
      );
    }
  } catch {
    // Corrupt storage starts over with the defaults.
  }
  return [...DEFAULT_HIDDEN_COLUMNS];
}

/**
 * The stored column order. The title always leads, unknown columns are
 * dropped, and missing ones follow the column they follow by default.
 */
export function parse_column_order(stored: string | null): TableColumnId[] {
  const defaults = TABLE_COLUMNS.map((column) => column.id);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored ?? "null");
  } catch {
    // Corrupt storage starts over with the default order.
  }
  if (!Array.isArray(parsed)) {
    return defaults;
  }
  const known = new Set<unknown>(defaults);
  const order: TableColumnId[] = [
    ...new Set<TableColumnId>([
      "title",
      ...parsed.filter((id): id is TableColumnId => known.has(id)),
    ]),
  ];
  defaults.forEach((id, index) => {
    if (!order.includes(id)) {
      order.splice(order.indexOf(defaults[index - 1]) + 1, 0, id);
    }
  });
  return order;
}

/**
 * Calendar days from the start to the due date, so 0 within one day.
 * Undefined without both dates or when the start is after the due date.
 */
export function duration_days(task: Task): number | undefined {
  return task.start_time && task.due_time && is_valid_date_range(task)
    ? day_number(task.due_time) - day_number(task.start_time)
    : undefined;
}

export const TABLE_GROUPS = ["column", "none", "priority", "due"] as const;
export type TableGroup = (typeof TABLE_GROUPS)[number];

export interface TableDisplay {
  group: TableGroup;
  /** Null keeps the order each column has on the board. */
  sort: (SortRule & { field: SortField }) | null;
  show_archived: boolean;
}

/** The stored grouping, sorting, and archived choice, each checked alone. */
export function parse_table_display(
  stored: string | null,
  hidden_columns: TableColumnId[],
): TableDisplay {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored ?? "null");
  } catch {
    // Corrupt storage starts over with the defaults.
  }
  const { group, sort, show_archived } = (parsed ?? {}) as Partial<
    Record<keyof TableDisplay, unknown>
  >;
  const rule = (sort ?? {}) as Partial<SortRule>;
  // Sorting shows and clears in the header, so its column must be visible.
  const sortable = TABLE_COLUMNS.some(
    (column: TableColumn) =>
      column.sort_field !== undefined &&
      column.sort_field === rule.field &&
      !hidden_columns.includes(column.id as TableColumnId),
  );
  return {
    group: TABLE_GROUPS.find((known) => known === group) ?? "column",
    sort:
      sortable && (rule.direction === "asc" || rule.direction === "desc")
        ? { field: rule.field as SortField, direction: rule.direction }
        : null,
    show_archived: show_archived === true,
  };
}

export interface TableEntry {
  key: string;
  task: Task;
  /** Null for archived tasks, which no longer belong to a column. */
  column: Column | null;
  archived: boolean;
  /** In the board's done column. */
  done: boolean;
  /** Open tasks this one still waits on. */
  waiting: number;
}

export type TableRow =
  | { kind: "group"; key: string; label: string; count: number }
  | { kind: "task"; key: string; entry: TableEntry };

export interface TableRows {
  rows: TableRow[];
  entries: TableEntry[];
}

export interface TableOptions {
  group: TableGroup;
  /** Null keeps the order each column has on the board. */
  sort: (SortRule & { field: SortField }) | null;
  now: Date;
  archives?: Archive[];
  show_archived?: boolean;
  search_text?: string;
  search_task_ids?: ReadonlySet<string> | null;
}

/**
 * The board's tasks as table rows: a heading per group followed by its tasks.
 * Archived tasks form a final group under every grouping. Sorting follows the
 * rules of column sorting, so pinned tasks lead and empty values go last.
 */
export function build_table_rows(
  columns: Column[],
  {
    group,
    sort,
    now,
    archives = [],
    show_archived = false,
    search_text = "",
    search_task_ids = null,
  }: TableOptions,
): TableRows {
  const done = done_column(columns);
  const open_ids = new Set(
    columns
      .filter((column) => column !== done)
      .flatMap((column) => column.tasks.map((task) => task.id)),
  );
  const sorted = (tasks: Task[]): Task[] =>
    sort
      ? sorted_column_tasks(
          { id: "", name: "", color: "", sort_rules: [sort], tasks },
          columns,
        )
      : tasks;
  const matches = (task: Task) =>
    task_matches_search(task, search_text, search_task_ids);

  const column_of = new Map<string, Column>();
  const board_order: Task[] = [];
  for (const column of columns) {
    for (const task of sorted_column_tasks(column, columns)) {
      if (matches(task)) {
        column_of.set(task.id, column);
        board_order.push(task);
      }
    }
  }
  const active = sorted(board_order).map((task): TableEntry => {
    const column = column_of.get(task.id) ?? null;
    const is_done = done !== undefined && column === done;
    return {
      key: `task:${task.id}`,
      task,
      column,
      archived: false,
      done: is_done,
      waiting: is_done
        ? 0
        : (task.blocked_by ?? []).filter((id) => open_ids.has(id)).length,
    };
  });

  const rows: TableRow[] = [];
  const entries: TableEntry[] = [];
  const add_group = (
    key: string,
    label: string | null,
    items: TableEntry[],
  ) => {
    if (items.length === 0) {
      return;
    }
    if (label !== null) {
      rows.push({
        kind: "group",
        key: `group:${key}`,
        label,
        count: items.length,
      });
    }
    for (const entry of items) {
      entries.push(entry);
      rows.push({ kind: "task", key: entry.key, entry });
    }
  };

  if (group === "none") {
    add_group("all", null, active);
  } else {
    const key_of = (entry: TableEntry): string =>
      group === "column"
        ? (entry.column?.id ?? "")
        : group === "priority"
          ? (entry.task.priority ?? "none")
          : // Finished tasks are no longer overdue or upcoming.
            entry.done
            ? "done"
            : due_bucket(entry.task, now);
    const buckets = new Map<string, TableEntry[]>();
    for (const entry of active) {
      const key = key_of(entry);
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.push(entry);
      } else {
        buckets.set(key, [entry]);
      }
    }
    const groups: { key: string; label: string }[] =
      group === "column"
        ? columns.map((column) => ({ key: column.id, label: column.name }))
        : group === "priority"
          ? [...[...TASK_PRIORITIES].reverse(), undefined].map((priority) => ({
              key: priority ?? "none",
              label: priority_label(priority),
            }))
          : [
              ...DUE_BUCKETS.map((bucket) => ({
                key: bucket as string,
                label: due_bucket_label(bucket),
              })),
              { key: "done", label: done?.name ?? "" },
            ];
    for (const { key, label } of groups) {
      add_group(key, label, buckets.get(key) ?? []);
    }
  }

  if (show_archived) {
    const newest_first = [...archives]
      .sort((left, right) => right.time.getTime() - left.time.getTime())
      .map(({ task }) => task)
      .filter(matches);
    add_group(
      "archived",
      m.explorer_archived(),
      sorted(newest_first).map((task) => ({
        key: `archived:${task.id}`,
        task,
        column: null,
        archived: true,
        done: false,
        waiting: 0,
      })),
    );
  }
  return { rows, entries };
}
