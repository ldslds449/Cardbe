import { describe, expect, it } from "vite-plus/test";
import { create_task, type Task } from "../../type/task.svelte";
import { create_column, type Column } from "../../type/column.svelte";
import { median, percentile, task_lifecycle } from "./lifecycle";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date(2024, 5, 30, 12);

function task(id: string, fields: Partial<Task> = {}): Task {
  return { ...create_task(), id, title: id, ...fields };
}
function ago(days: number) {
  return new Date(now.getTime() - days * DAY);
}
function column(tasks: Task[], name = "Doing"): Column {
  return create_column(name, name, "", tasks);
}

describe("task lifecycle", () => {
  it("measures completion, lead time, due dates and the previous period", () => {
    const archives = [
      { time: ago(1), task: task("a", { created_time: ago(3) }) },
      {
        time: ago(2),
        task: task("b", { created_time: ago(2.5), due_time: ago(3) }),
      },
      // A date-only due date covers its whole day.
      {
        time: ago(5),
        task: task("c", {
          created_time: ago(20),
          due_time: new Date(2024, 5, 25),
        }),
      },
      { time: ago(6), task: task("legacy") },
      { time: ago(10), task: task("previous", { created_time: ago(11) }) },
      { time: ago(20), task: task("old", { created_time: ago(21) }) },
    ];
    const result = task_lifecycle(archives, [], 7, now);
    expect(result.completed).toBe(4);
    expect(result.previous_completed).toBe(1);
    expect(result.unknown_created).toBe(1);
    expect(result.lead_time_count).toBe(3);
    expect(result.lead_time_median).toBe(2 * DAY);
    expect(result.lead_time_p85).toBe(15 * DAY);
    expect(result.distribution).toEqual([1, 1, 0, 0, 1, 0]);
    expect(result.due_completed).toBe(2);
    expect(result.on_time).toBe(1);

    const all = task_lifecycle(archives, [], "all", now);
    expect(all.completed).toBe(6);
    expect(all.previous_completed).toBeNull();
    expect(all.weekly).toHaveLength(52);
  });

  it("ignores future archives and creation times after the archive", () => {
    const result = task_lifecycle(
      [
        { time: new Date(now.getTime() + DAY), task: task("future") },
        { time: ago(1), task: task("skewed", { created_time: ago(0) }) },
      ],
      [],
      30,
      now,
    );
    expect(result.completed).toBe(1);
    expect(result.lead_time_median).toBeNull();
    expect(result.unknown_created).toBe(1);
  });

  it("orders tasks of the same age by their numeric ID", () => {
    const created_time = ago(3);
    const columns = [
      column(
        ["task_10", "task_9", "task_100"].map((id) =>
          task(id, { created_time }),
        ),
      ),
    ];
    expect(
      task_lifecycle([], columns, 30, now).aging.map((item) => item.task.id),
    ).toEqual(["task_9", "task_10", "task_100"]);
  });

  it("orders aging tasks and counts overdue ones without creation times", () => {
    const columns = [
      column([
        task("new", { created_time: ago(1) }),
        task("stale", { created_time: ago(40), due_time: ago(2) }),
        task("unknown", { due_time: ago(1) }),
      ]),
      column(
        [
          task("today", {
            created_time: ago(5),
            due_time: new Date(2024, 5, 30),
          }),
        ],
        "Todo",
      ),
    ];
    const result = task_lifecycle([], columns, 30, now);
    expect(result.aging.map((item) => item.task.id)).toEqual([
      "stale",
      "today",
      "new",
    ]);
    expect(result.aging[0]).toMatchObject({
      column_name: "Doing",
      age: 40 * DAY,
      overdue: 2 * DAY,
    });
    expect(result.aging[1].overdue).toBeNull();
    expect(result.overdue).toBe(2);
  });

  it("groups completion, due dates and overdue tasks per label", () => {
    const archives = [
      {
        time: ago(1),
        task: task("a", {
          created_time: ago(2),
          due_time: ago(0.5),
          labels: ["work", "home"],
        }),
      },
      {
        time: ago(1),
        task: task("b", {
          created_time: ago(4),
          due_time: ago(2),
          labels: ["work"],
        }),
      },
      { time: ago(1), task: task("c", { created_time: ago(3) }) },
    ];
    const columns = [
      column([
        task("d", { created_time: ago(1), due_time: ago(1), labels: ["home"] }),
        task("e", { due_time: ago(1), labels: ["garden"] }),
        task("f", { created_time: ago(1), labels: ["garden"] }),
      ]),
    ];
    const empty = { median: null, due_completed: 0, on_time: 0 };
    expect(task_lifecycle(archives, columns, 30, now).by_label).toEqual([
      {
        label: "work",
        completed: 2,
        median: 2 * DAY,
        due_completed: 2,
        on_time: 1,
        overdue: 0,
      },
      {
        label: "home",
        completed: 1,
        median: DAY,
        due_completed: 1,
        on_time: 1,
        overdue: 1,
      },
      {
        label: "",
        completed: 1,
        median: 2 * DAY,
        due_completed: 0,
        on_time: 0,
        overdue: 0,
      },
      { label: "garden", completed: 0, ...empty, overdue: 1 },
    ]);
  });

  it("buckets created and completed tasks into calendar weeks", () => {
    const result = task_lifecycle(
      [{ time: ago(1), task: task("a", { created_time: ago(8) }) }],
      [column([task("b", { created_time: ago(0) })])],
      30,
      now,
    );
    expect(result.weekly).toHaveLength(12);
    // `now` is a Sunday, so the archive on Saturday belongs to the prior week.
    expect(result.weekly[11]).toMatchObject({
      start: new Date(2024, 5, 30),
      created: 1,
      completed: 0,
    });
    expect(result.weekly[10]).toMatchObject({ created: 0, completed: 1 });
    expect(result.weekly[9]).toMatchObject({ created: 1, completed: 0 });
    expect(result.weekly.every((week) => week.start.getDay() === 0)).toBe(true);
  });
});

it("computes median and nearest-rank percentiles", () => {
  expect(median([])).toBeNull();
  expect(median([1, 3])).toBe(2);
  expect(median([1, 2, 9])).toBe(2);
  expect(percentile([], 0.85)).toBeNull();
  expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.85)).toBe(9);
});
