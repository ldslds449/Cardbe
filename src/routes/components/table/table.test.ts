import { render } from "svelte/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { m } from "#lib/paraglide/messages.js";
import { setLocale } from "#lib/paraglide/runtime.js";

import { create_archive } from "../../type/archive.svelte";
import { create_column, type Column } from "../../type/column.svelte";
import { create_task, type Task } from "../../type/task.svelte";
import {
  build_table_rows,
  DEFAULT_HIDDEN_COLUMNS,
  duration_days,
  parse_column_order,
  parse_column_widths,
  parse_table_display,
  parse_hidden_columns,
  TABLE_COLUMNS,
  type TableOptions,
} from "./table";
import { TableViewState } from "./table-state.svelte";
import TableView from "./table_view.svelte";

const now = new Date(2026, 2, 10, 15, 30);

function task(id: string, values: Partial<Task> = {}): Task {
  return { ...create_task(id, `Title ${id}`), ...values };
}

function layout(columns: Column[], options: Partial<TableOptions> = {}) {
  return build_table_rows(columns, {
    group: "column",
    sort: null,
    now,
    ...options,
  }).rows.map((row) =>
    row.kind === "group" ? `# ${row.label} ${row.count}` : row.entry.task.id,
  );
}

describe("table rows", () => {
  it("keeps the board's order, including each column's own sorting", () => {
    const columns = [
      create_column("a", "Todo", "", [task("z"), task("y")]),
      create_column("b", "Empty"),
      create_column(
        "c",
        "Doing",
        "",
        [task("2"), task("1"), task("9", { pinned: true })],
        [{ field: "title", direction: "asc" }],
      ),
    ];
    expect(layout(columns)).toEqual([
      "# Todo 2",
      "z",
      "y",
      "# Doing 3",
      "9",
      "1",
      "2",
    ]);
    expect(layout(columns, { group: "none" })).toEqual([
      "z",
      "y",
      "9",
      "1",
      "2",
    ]);
  });

  it("sorts across columns with empty values last", () => {
    const columns = [
      create_column("a", "Todo", "", [
        task("none"),
        task("low", { priority: "low" }),
      ]),
      create_column("b", "Doing", "", [task("urgent", { priority: "urgent" })]),
    ];
    expect(
      layout(columns, {
        group: "none",
        sort: { field: "priority", direction: "desc" },
      }),
    ).toEqual(["urgent", "low", "none"]);
  });

  it("groups by priority and by due date", () => {
    const columns = [
      create_column("a", "Todo", "", [
        task("later", { due_time: new Date(2026, 3, 1), priority: "low" }),
        task("undated"),
        task("late", { due_time: new Date(2026, 2, 9), priority: "urgent" }),
        task("today", { due_time: new Date(2026, 2, 10) }),
      ]),
    ];
    expect(layout(columns, { group: "priority" })).toEqual([
      `# ${m.task_priority_urgent()} 1`,
      "late",
      `# ${m.task_priority_low()} 1`,
      "later",
      `# ${m.task_priority_none()} 2`,
      "undated",
      "today",
    ]);
    expect(layout(columns, { group: "due" })).toEqual([
      `# ${m.explorer_overdue()} 1`,
      "late",
      `# ${m.workspace_today()} 1`,
      "today",
      `# ${m.today_upcoming()} 1`,
      "later",
      `# ${m.today_unscheduled()} 1`,
      "undated",
    ]);
  });

  it("keeps finished tasks out of the due date groups", () => {
    const columns = [
      create_column("a", "Todo", "", [task("1")]),
      {
        ...create_column("b", "Shipped", "", [
          task("2", { due_time: new Date(2026, 0, 1) }),
        ]),
        done: true,
      },
    ];
    expect(layout(columns, { group: "due" })).toEqual([
      `# ${m.today_unscheduled()} 1`,
      "1",
      "# Shipped 1",
      "2",
    ]);
  });

  it("lists archived tasks last, newest first, only when shown", () => {
    const columns = [create_column("a", "Todo", "", [task("1")])];
    const archives = [
      create_archive(new Date(2026, 0, 1), task("old")),
      create_archive(new Date(2026, 1, 1), task("new")),
    ];
    expect(layout(columns, { archives })).toEqual(["# Todo 1", "1"]);
    for (const group of ["column", "none", "priority", "due"] as const) {
      expect(
        layout(columns, { archives, show_archived: true, group }).slice(-3),
      ).toEqual([`# ${m.explorer_archived()} 2`, "new", "old"]);
    }
  });

  it("filters active and archived tasks by the board search", () => {
    const columns = [create_column("a", "Todo", "", [task("1"), task("2")])];
    const options = {
      archives: [create_archive(now, task("3"))],
      show_archived: true,
      search_text: "x",
    };
    expect(
      layout(columns, { ...options, search_task_ids: new Set(["2"]) }),
    ).toEqual(["# Todo 1", "2"]);
    expect(
      layout(columns, { ...options, search_task_ids: new Set<string>() }),
    ).toEqual([]);
  });

  it("counts only open tasks that still block an open task", () => {
    const columns = [
      create_column("a", "Todo", "", [
        task("1", { blocked_by: ["2", "3", "gone"] }),
        task("2"),
      ]),
      {
        ...create_column("b", "Done", "", [task("3", { blocked_by: ["2"] })]),
        done: true,
      },
    ];
    const { entries } = build_table_rows(columns, {
      group: "column",
      sort: null,
      now,
    });
    expect(
      entries.map(({ task, waiting, done }) => [task.id, waiting, done]),
    ).toEqual([
      ["1", 1, false],
      ["2", 0, false],
      ["3", 0, true],
    ]);
  });
});

it("counts calendar days from start to due date", () => {
  const start_time = new Date(2026, 2, 1, 22);
  const days = (due_time?: Date, start: Date | undefined = start_time) =>
    duration_days(task("1", { start_time: start, due_time }));
  expect(days(new Date(2026, 2, 3, 1))).toBe(2);
  // A date-only due date lasts through its day.
  expect(days(new Date(2026, 2, 1))).toBe(0);
  expect(days(new Date(2026, 1, 27))).toBeUndefined();
  expect(days()).toBeUndefined();
  expect(
    duration_days(task("1", { due_time: new Date(2026, 2, 3) })),
  ).toBeUndefined();
});

describe("table view state", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("restores a valid column order and places new columns", () => {
    const defaults = TABLE_COLUMNS.map((column) => column.id);
    for (const stored of [null, "{", "{}"]) {
      expect(parse_column_order(stored)).toEqual(defaults);
    }
    const stored = defaults.filter((id) => id !== "duration").reverse();
    const order = parse_column_order(
      JSON.stringify([...stored, "unknown", "labels"]),
    );
    expect(order[0]).toBe("title");
    expect([...order].sort()).toEqual([...defaults].sort());
    expect(order[order.indexOf("start_time") + 1]).toBe("duration");
  });

  it("moves columns and remembers the order", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const view = new TableViewState();
    view.move_column("labels", "column");
    expect(view.column_order.slice(0, 3)).toEqual([
      "title",
      "labels",
      "column",
    ]);
    view.shift_column("labels", -1);
    expect(view.column_order[1]).toBe("labels");
    view.shift_column("labels", 1);
    expect(view.column_order.slice(1, 3)).toEqual(["column", "labels"]);
    view.move_column("title", null);
    view.move_column("column", "title");
    view.move_column("column", null);
    expect(view.column_order[0]).toBe("title");
    expect(view.column_order.at(-1)).toBe("column");
    expect(new TableViewState().column_order).toEqual(view.column_order);
  });

  it("validates stored columns and always shows the title", () => {
    for (const stored of [null, "{", "{}", "3"]) {
      expect(parse_hidden_columns(stored)).toEqual(DEFAULT_HIDDEN_COLUMNS);
    }
    expect(parse_hidden_columns("[]")).toEqual([]);
    expect(parse_hidden_columns('["title","labels","unknown",4]')).toEqual([
      "labels",
    ]);
  });

  it("remembers hidden columns on this device", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const view = new TableViewState();
    view.set_column_shown("labels", false);
    view.set_column_shown("created_time", true);
    const restored = new TableViewState().hidden_columns;
    expect(restored).toContain("labels");
    expect(restored).not.toContain("created_time");
  });

  it("cycles sorting and keeps expansion separate per board", () => {
    const view = new TableViewState();
    view.cycle_sort("priority");
    expect(view.sort).toEqual({ field: "priority", direction: "desc" });
    view.cycle_sort("priority");
    expect(view.sort).toEqual({ field: "priority", direction: "asc" });
    view.cycle_sort("priority");
    expect(view.sort).toBeNull();

    view.cycle_sort("priority");
    view.set_column_shown("labels", false);
    expect(view.sort).not.toBeNull();
    view.set_column_shown("priority", false);
    expect(view.sort).toBeNull();

    view.set_expanded(1, ["task:1"], true);
    expect(view.is_expanded(1, "task:1")).toBe(true);
    expect(view.is_expanded(2, "task:1")).toBe(false);
  });
});

describe("remembered table display", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("drops invalid widths and choices one by one", () => {
    for (const stored of [null, "{", "3", "[]"]) {
      expect(parse_column_widths(stored)).toEqual({});
      expect(parse_table_display(stored, [])).toEqual({
        group: "column",
        sort: null,
        show_archived: false,
      });
    }
    expect(
      parse_column_widths('{"title":300,"labels":1,"due_time":"9","x":200}'),
    ).toEqual({ title: 300 });
    const stored =
      '{"group":"due","sort":{"field":"priority","direction":"desc"},"show_archived":1}';
    expect(parse_table_display(stored, [])).toEqual({
      group: "due",
      sort: { field: "priority", direction: "desc" },
      show_archived: false,
    });
    expect(parse_table_display(stored, ["priority"]).sort).toBeNull();
    expect(
      parse_table_display('{"sort":{"field":"priority"}}', []).sort,
    ).toBeNull();
  });

  it("restores grouping, sorting, archived tasks, and widths", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const view = new TableViewState();
    view.group = "priority";
    view.cycle_sort("title");
    view.show_archived = true;
    view.set_column_width("labels", 5000);
    view.set_column_width("due_time", 200, false);
    const restored = new TableViewState();
    expect(restored.group).toBe("priority");
    expect(restored.sort).toEqual({ field: "title", direction: "asc" });
    expect(restored.show_archived).toBe(true);
    expect(restored.column_widths).toEqual({ labels: 2000 });
    restored.set_column_width("title", 300);
    restored.reset_column_width("title");
    expect(new TableViewState().column_widths).toEqual({ labels: 2000 });
    restored.reset_column_widths();
    expect(new TableViewState().column_widths).toEqual({});
  });
});

it.each(["en", "zh-TW", "zh-CN"] as const)(
  "renders the table in %s",
  (locale) => {
    setLocale(locale);
    try {
      const view = new TableViewState();
      view.cycle_sort("title");
      const columns = [
        create_column("a", "Todo", "", [
          task("1", {
            items: [
              { id: "i1", text: "One", completed: true },
              { id: "i2", text: "Two", completed: false },
            ],
          }),
        ]),
      ];
      const { body } = render(TableView, { props: { view, columns } });
      expect(body).toContain("Title 1");
      expect(body).toContain('aria-sort="ascending"');
      expect(body).toContain(m.table_summary({ count: 1 }));
      expect(body).toContain(m.table_details({ name: "Title 1" }));
      expect(body).toContain(
        m.task_checklist_progress({ completed: 1, total: 2 }),
      );

      const empty = render(TableView, { props: { view, columns: [] } }).body;
      expect(empty).toContain(m.table_empty_title());
      const unmatched = render(TableView, {
        props: {
          view,
          columns,
          search_text: "x",
          search_task_ids: new Set<string>(),
        },
      }).body;
      expect(unmatched).toContain(m.explorer_no_matching());
      expect(unmatched).not.toContain(m.table_empty_title());
    } finally {
      setLocale("en");
    }
  },
);
