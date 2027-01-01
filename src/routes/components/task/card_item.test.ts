import { render } from "svelte/server";
import { expect, it, vi } from "vite-plus/test";
import type { ComponentProps } from "svelte";
import * as m from "#lib/paraglide/messages.js";
import type { Task } from "../../type/task.svelte";
import CardItem from "./card_item.svelte";

// Dragging needs the board's provider and a browser.
vi.mock("@dnd-kit-svelte/svelte/sortable", () => ({
  useSortable: () => ({
    ref: () => {},
    isDragging: { current: false },
    isDropTarget: { current: false },
  }),
}));

const year = new Date().getFullYear();
const task: Task = {
  id: "1",
  title: "A card",
  description: "Some details",
  color: "#6b7280",
  labels: [],
  items: [{ id: "i1", text: "First step", completed: false }],
  start_time: new Date(year, 2, 4),
  due_time: new Date(year, 4, 6),
  created_time: new Date(year, 0, 2, 8, 30),
  recurrence: { frequency: "daily", interval: 1 },
} as unknown as Task;

function card(props: Partial<ComponentProps<typeof CardItem>> = {}) {
  return render(CardItem, {
    props: {
      task,
      index: 0,
      expand_content: false,
      onToggleContent: () => {},
      onViewTask: () => {},
      onEditTask: () => {},
      onDuplicateTask: () => {},
      onDeleteTask: () => {},
      onArchiveTask: () => {},
      ...props,
    },
  }).body;
}

it("leaves the start and created dates off unless asked", () => {
  const original = card();
  expect(original).not.toContain(m.task_start_time());
  expect(original).not.toContain(m.task_created_time());
  expect(original).not.toContain("line-clamp");
  const full = card({ hidden_fields: [] });
  expect(full).toContain("Mar 4");
  expect(full).toContain("Jan 2");
  expect(full).not.toContain("08:30");
});

it("shows the due date and the repeat separately", () => {
  const repeat = card({ hidden_fields: ["due"] });
  expect(repeat).not.toContain("May 6");
  expect(repeat).toContain("lucide-repeat-2");
  const due = card({ hidden_fields: ["recurrence"] });
  expect(due).toContain("May 6");
  expect(due).not.toContain("lucide-repeat-2");
});

it("limits what an expanded card shows", () => {
  const expanded = card({ expand_content: true });
  expect(expanded).toContain("First step");
  expect(expanded).toContain("Some details");
  const limited = card({
    expand_content: true,
    checklist_limit: 0,
    hidden_fields: ["description"],
  });
  expect(limited).toContain('role="progressbar"');
  expect(limited).not.toContain("First step");
  expect(limited).not.toContain("Some details");
  // The length stays while the text itself isn't shown.
  expect(limited).toContain(m.task_description_length({ count: 12 }));
});

it("offers to expand only when that shows more", () => {
  const label = `aria-label="${m.task_expand()}"`;
  expect(card()).toContain(label);
  expect(card({ checklist_limit: 0 })).toContain(label);
  expect(
    card({ checklist_limit: 0, hidden_fields: ["description"] }),
  ).not.toContain(label);
});

it("cuts long titles to the chosen lines", () => {
  expect(card({ title_lines: 2 })).toContain("line-clamp-2");
});

it("wraps the title the same whatever the card shows", () => {
  const spacer = (body: string) =>
    /float-right[^>]*style="([^"]*)"/.exec(body)?.[1];
  const shown = card({ hidden_fields: [] });
  expect(spacer(shown)).toContain("width");
  expect(
    spacer(
      card({ checklist_limit: 0, hidden_fields: ["description", "checklist"] }),
    ),
  ).toBe(spacer(shown));
});
