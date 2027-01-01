import { describe, expect, it } from "vite-plus/test";

import type { Archive } from "../../type/archive.svelte";
import type { Column } from "../../type/column.svelte";
import type { Task } from "../../type/task.svelte";
import {
  build_gantt_rows,
  build_gantt_timeline,
  gantt_header_cells,
  gantt_column_rows,
  select_gantt_task,
  unit_end,
  unit_start,
  visible_cells,
  visible_row_range,
} from "./gantt";
import { date_from_day_number, day_number } from "../../utils/task-date-range";

function make_task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task_1",
    title: "Task",
    description: "",
    color: "",
    start_time: undefined,
    due_time: undefined,
    labels: [],
    items: [],
    recurrence: undefined,
    ...overrides,
  };
}

function make_column(id: string, tasks: Task[]): Column {
  return { id, name: id, color: "", sort_rules: [], tasks };
}

const day = (year: number, month: number, date: number) =>
  day_number(new Date(year, month, date));

describe("build_gantt_rows", () => {
  it("groups dated tasks by column in start order and counts undated tasks", () => {
    const late = make_task({
      id: "task_1",
      start_time: new Date(2026, 9, 10),
      due_time: new Date(2026, 9, 12),
    });
    const early = make_task({ id: "task_2", due_time: new Date(2026, 9, 3) });
    const undated = make_task({ id: "task_3" });
    const columns = [
      make_column("todo", [late, undated, early]),
      make_column("empty", [make_task({ id: "task_4" })]),
    ];

    const result = build_gantt_rows(columns, "");

    expect(result.task_count).toBe(2);
    expect(result.undated_count).toBe(2);
    expect(result.rows.map((row) => row.key)).toEqual([
      "column:todo",
      "column:todo:task_2",
      "column:todo:task_1",
    ]);
  });

  it("keeps board order for equal ranges", () => {
    const due_time = new Date(2026, 9, 3);
    const tasks = ["task_3", "task_1", "task_2"].map((id) =>
      make_task({ id, due_time }),
    );

    const result = build_gantt_rows([make_column("todo", tasks)], "");

    expect(
      result.rows.flatMap((row) =>
        row.kind === "task" ? [row.entry.task.id] : [],
      ),
    ).toEqual(["task_3", "task_1", "task_2"]);
  });

  it("filters by search results and appends archived tasks when shown", () => {
    const due_time = new Date(2026, 9, 3);
    const columns = [
      make_column("todo", [
        make_task({ id: "task_1", due_time }),
        make_task({ id: "task_2", due_time }),
      ]),
    ];
    const archives = [
      { time: new Date(), task: make_task({ id: "task_9", due_time }) },
    ];
    const ids = new Set(["task_2", "task_9"]);

    const hidden = build_gantt_rows(columns, "x", archives, false, ids);
    const shown = build_gantt_rows(columns, "x", archives, true, ids);

    expect(hidden.rows.map((row) => row.key)).toEqual([
      "column:todo",
      "column:todo:task_2",
    ]);
    expect(shown.rows.map((row) => row.key)).toEqual([
      "column:todo",
      "column:todo:task_2",
      "archived",
      "archived:task_9",
    ]);
    const archived = shown.rows[3];
    expect(archived.kind === "task" && archived.entry.archived).toBe(true);
    expect(archived.kind === "task" && archived.entry.column).toBeNull();
  });
});

describe("scale units", () => {
  it("aligns weeks to Sunday and months to their first and last days", () => {
    const wednesday = day(2026, 9, 14);

    expect(unit_start(wednesday, "week")).toBe(day(2026, 9, 11));
    expect(unit_end(wednesday, "week")).toBe(day(2026, 9, 17));
    expect(unit_start(wednesday, "month")).toBe(day(2026, 9, 1));
    expect(unit_end(wednesday, "month")).toBe(day(2026, 9, 31));
    expect(unit_start(day(2024, 1, 10), "month")).toBe(day(2024, 1, 1));
    expect(unit_end(day(2024, 1, 10), "month")).toBe(day(2024, 1, 29));
  });
});

describe("build_gantt_timeline", () => {
  it("covers today and every task with padding aligned to whole units", () => {
    const today = day(2026, 9, 18);
    const rows = build_gantt_rows(
      [
        make_column("todo", [
          make_task({
            start_time: new Date(2026, 10, 2),
            due_time: new Date(2026, 11, 20),
          }),
        ]),
      ],
      "",
    ).rows;

    const timeline = build_gantt_timeline(rows, today, "month");

    expect(timeline.first_day).toBe(day(2026, 7, 1));
    expect(timeline.last_day).toBe(day(2027, 1, 28));
    expect(timeline.width).toBe(
      (timeline.last_day - timeline.first_day + 1) * timeline.day_width,
    );
  });

  it("centers an empty board on today", () => {
    const today = day(2026, 9, 18);

    const timeline = build_gantt_timeline([], today, "day");

    expect(timeline.first_day).toBe(today - 14);
    expect(timeline.last_day).toBe(today + 14);
  });

  it("extends the end to fill the viewport width in whole units", () => {
    const today = day(2026, 9, 18);

    const timeline = build_gantt_timeline([], today, "month", 2000);

    expect(timeline.width).toBeGreaterThanOrEqual(2000);
    expect(timeline.last_day).toBe(unit_end(timeline.last_day, "month"));
    expect(timeline.first_day).toBe(day(2026, 7, 1));
  });

  it("adds extension days beyond the padding on both sides", () => {
    const today = day(2026, 9, 18);

    const timeline = build_gantt_timeline([], today, "day", 0, 30, 45);

    expect(timeline.first_day).toBe(today - 14 - 30);
    expect(timeline.last_day).toBe(today + 14 + 45);
  });
});

describe("gantt_header_cells", () => {
  it("splits the timeline into clipped unit cells without gaps", () => {
    const timeline = {
      first_day: day(2026, 9, 25),
      last_day: day(2026, 10, 3),
      day_width: 10,
      width: 100,
    };

    const months = gantt_header_cells(timeline, "month");
    const weeks = gantt_header_cells(timeline, "week");

    expect(months.map((cell) => [cell.x, cell.width])).toEqual([
      [0, 70],
      [70, 30],
    ]);
    expect(date_from_day_number(months[1].day)).toEqual(new Date(2026, 10, 1));
    // 2026-10-25 is a Sunday.
    expect(weeks.map((cell) => [cell.x, cell.width])).toEqual([
      [0, 70],
      [70, 30],
    ]);
    expect(gantt_header_cells(timeline, "day")).toHaveLength(10);
    expect(gantt_header_cells(timeline, "year")).toEqual([
      {
        key: `year:${timeline.first_day}`,
        day: timeline.first_day,
        x: 0,
        width: 100,
      },
    ]);
  });

  it("keeps day cells aligned across a daylight saving change", () => {
    const timeline = {
      first_day: day(2026, 2, 7),
      last_day: day(2026, 2, 10),
      day_width: 1,
      width: 4,
    };

    expect(
      gantt_header_cells(timeline, "day").map((cell) =>
        date_from_day_number(cell.day).getDate(),
      ),
    ).toEqual([7, 8, 9, 10]);
  });
});

describe("visible_cells", () => {
  const cells = Array.from({ length: 100 }, (_, index) => ({
    key: `day:${index}`,
    day: index,
    x: index * 10,
    width: 10,
  }));

  it("keeps the cells within a screen of the viewport", () => {
    const keys = (left: number) =>
      visible_cells(cells, left, 100).map((cell) => cell.day);
    expect(keys(0)).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect(keys(450)).toEqual(Array.from({ length: 40 }, (_, i) => 30 + i));
    // The window only moves once the scroll crosses a viewport width.
    expect(keys(499)).toEqual(keys(450));
    expect(keys(950).at(-1)).toBe(99);
  });

  it("keeps a wide cell that spans the window", () => {
    const wide = [{ key: "month:0", day: 0, x: 0, width: 5000 }];
    expect(visible_cells(wide, 2000, 100)).toEqual(wide);
  });

  it("keeps every cell before the viewport is measured", () => {
    expect(visible_cells(cells, 0, 0)).toBe(cells);
  });
});

describe("visible_row_range", () => {
  it("returns the rows in view with overscan, clamped to the row count", () => {
    expect(visible_row_range(0, 100, 20, 50, 2)).toEqual({ start: 0, end: 7 });
    expect(visible_row_range(400, 100, 20, 50, 2)).toEqual({
      start: 18,
      end: 27,
    });
    expect(visible_row_range(990, 100, 20, 50, 2)).toEqual({
      start: 47,
      end: 50,
    });
    expect(visible_row_range(0, 100, 20, 0)).toEqual({ start: 0, end: 0 });
  });
});

describe("select_gantt_task", () => {
  const due_time = new Date(2026, 5, 10);
  const column = (id: string, ...ids: string[]) =>
    ({
      id,
      name: id,
      tasks: ids.map((task_id) => make_task({ id: task_id, due_time })),
    }) as Column;
  const { rows } = build_gantt_rows(
    [column("one", "a", "b"), column("two", "c", "d")],
    "",
    [{ task: make_task({ id: "z", due_time }) } as never],
    true,
  );

  it("toggles one task without changing the given selection", () => {
    const selected = new Set(["a"]);
    expect([...select_gantt_task(rows, selected, "c")]).toEqual(["a", "c"]);
    expect([...select_gantt_task(rows, selected, "a")]).toEqual([]);
    expect([...selected]).toEqual(["a"]);
  });

  it("selects a range across groups in either direction", () => {
    expect([...select_gantt_task(rows, new Set(["b"]), "d", "b")]).toEqual([
      "b",
      "c",
      "d",
    ]);
    expect(select_gantt_task(rows, new Set(["d"]), "b", "d")).toEqual(
      new Set(["b", "c", "d"]),
    );
  });

  it("toggles when the anchor is no longer shown", () => {
    expect([...select_gantt_task(rows, new Set(), "b", "gone")]).toEqual(["b"]);
  });
});

describe("gantt_column_rows", () => {
  it("finds the column rows at a position", () => {
    const task = (id: string) =>
      make_task({ id, due_time: new Date(2026, 5, 1) });
    const { rows } = build_gantt_rows(
      [
        make_column("a", [task("task_1"), task("task_2")]),
        make_column("empty", []),
        make_column("b", [task("task_3")]),
      ],
      "",
      [{ task: task("task_4") } as Archive],
      true,
    );
    const at = (index: number) => {
      const found = gantt_column_rows(rows, index);
      return found && [found.column.id, found.start, found.count];
    };
    expect([0, 1, 2].map(at)).toEqual(Array(3).fill(["a", 0, 3]));
    expect([3, 4].map(at)).toEqual(Array(2).fill(["b", 3, 2]));
    // The archived group, and positions outside the rows.
    expect([5, 6, 7, -1].map(at)).toEqual([null, null, null, null]);
  });
});

it("starts weeks on Monday when asked", () => {
  const sunday = day(2026, 9, 18);
  expect(unit_start(sunday, "week", 1)).toBe(day(2026, 9, 12));
  expect(unit_end(sunday, "week", 1)).toBe(sunday);
  const timeline = build_gantt_timeline([], sunday, "week", 0, 0, 0, 1);
  const weeks = gantt_header_cells(timeline, "week", 1);
  expect(weeks.every((cell) => cell.width === 7 * timeline.day_width)).toBe(
    true,
  );
  expect(date_from_day_number(weeks[0].day).getDay()).toBe(1);
});

it("zooms the day width and still fills the viewport", () => {
  const today = day_number(new Date(2026, 6, 10));
  const zoomed = build_gantt_timeline([], today, "day", 3000, 0, 0, 0, 0.5);
  expect(zoomed.day_width).toBe(18);
  expect(zoomed.width).toBeGreaterThanOrEqual(3000);
});
