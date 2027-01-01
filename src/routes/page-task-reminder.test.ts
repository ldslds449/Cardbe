import { readFileSync } from "node:fs";
import { parse } from "svelte/compiler";
import { transpile } from "typescript";
import { expect, it, vi } from "vite-plus/test";
import { create_task, serialize_task, type Task } from "./type/task.svelte";

const source = readFileSync(new URL("./+page.svelte", import.meta.url), "utf8");
const names = new Set(["chosen_reminder", "save_task_edit", "add_dialog_task"]);
const functions = parse(source, { modern: true })
  .instance!.content.body.filter(
    (node) => node.type === "FunctionDeclaration" && names.has(node.id!.name),
  )
  .map((node) => {
    const { start, end } = node as typeof node & { start: number; end: number };
    return source.slice(start, end);
  })
  .join("\n");

function task(title = "Card", due: Date | undefined = new Date(1000)) {
  return create_task("task_3", title, "", "", undefined, due);
}

function editor(dialog_task: Task, dialog_reminder?: number | null) {
  const calls: unknown[][] = [];
  const board = {
    update_task: vi.fn(async (id: string) => {
      calls.push(["update", id]);
      return true;
    }),
    set_task_reminder: vi.fn(async (id: string, minutes: number | null) => {
      calls.push(["reminder", id, minutes]);
      return true;
    }),
    add_new_task: vi.fn(
      async (
        _column: string,
        _task: Task,
        _after: null,
        created: (id: string) => void,
      ) => {
        created("task_42");
        return true;
      },
    ),
  };
  const scope = { board, dialog_task, dialog_reminder, serialize_task };
  const actions = new Function(
    ...Object.keys(scope),
    transpile(`${functions}\nreturn { save_task_edit, add_dialog_task };`),
  )(...Object.values(scope));
  return { board, calls, ...actions };
}

it("saves only the reminder when the card itself is unchanged", async () => {
  const page = editor(task(), null);
  expect(await page.save_task_edit("task_3", task())).toBe(true);
  expect(page.calls).toEqual([["reminder", "task_3", null]]);
});

it("saves the card before its reminder and stops when the card fails", async () => {
  const page = editor(task("Renamed"), 15);
  expect(await page.save_task_edit("task_3", task())).toBe(true);
  expect(page.calls).toEqual([
    ["update", "task_3"],
    ["reminder", "task_3", 15],
  ]);

  page.board.update_task.mockResolvedValueOnce(false);
  page.board.set_task_reminder.mockClear();
  expect(await page.save_task_edit("task_3", task())).toBe(false);
  expect(page.board.set_task_reminder).not.toHaveBeenCalled();
});

it("leaves the reminder alone when unchanged or without a due time", async () => {
  const unchanged = editor(task());
  await unchanged.save_task_edit("task_3", task());
  expect(unchanged.calls).toEqual([["update", "task_3"]]);

  const undated = task();
  undated.due_time = undefined;
  const without_due = editor(undated, 15);
  await without_due.save_task_edit("task_3", task());
  await without_due.add_dialog_task("column_1");
  expect(without_due.calls).toEqual([["update", "task_3"]]);
});

it("saves a new card's reminder under its persisted ID", async () => {
  const page = editor(task(), 0);
  const created = vi.fn();
  expect(await page.add_dialog_task("column_1", created)).toBe(true);
  expect(page.calls).toEqual([["reminder", "task_42", 0]]);
  expect(created).toHaveBeenCalledWith("task_42");
});
