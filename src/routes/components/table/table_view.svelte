<script lang="ts">
  import { m } from "#lib/paraglide/messages.js";
  import "#lib/i18n/locale.svelte.js";
  import { formatDateTime, formatNumber } from "#lib/i18n/index.js";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as ContextMenu from "#lib/components/ui/context-menu/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import * as Empty from "#lib/components/ui/empty/index.js";
  import { ScrollArea } from "#lib/components/ui/scroll-area/index.js";
  import * as Table from "#lib/components/ui/table/index.js";
  import { onDestroy, onMount, tick, untrack } from "svelte";

  import ArrowDownIcon from "@lucide/svelte/icons/arrow-down";
  import ArrowUpIcon from "@lucide/svelte/icons/arrow-up";
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import ChevronsDownUpIcon from "@lucide/svelte/icons/chevrons-down-up";
  import ChevronsUpDownIcon from "@lucide/svelte/icons/chevrons-up-down";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import EllipsisIcon from "@lucide/svelte/icons/ellipsis";
  import GaugeIcon from "@lucide/svelte/icons/gauge";
  import HourglassIcon from "@lucide/svelte/icons/hourglass";
  import LayersIcon from "@lucide/svelte/icons/layers";
  import LayoutTemplateIcon from "@lucide/svelte/icons/layout-template";
  import PinIcon from "@lucide/svelte/icons/pin";
  import SearchXIcon from "@lucide/svelte/icons/search-x";
  import Share2Icon from "@lucide/svelte/icons/share-2";
  import SlidersHorizontalIcon from "@lucide/svelte/icons/sliders-horizontal";
  import TableIcon from "@lucide/svelte/icons/table";
  import UndoIcon from "@lucide/svelte/icons/undo-2";

  import {
    remember_scroll,
    remembered_scroll,
  } from "../../board-scroll-memory";
  import RowDensityMenu from "../workspace/row_density_menu.svelte";
  import { view_preferences } from "../../view-preferences.svelte";
  import type { Archive } from "../../type/archive.svelte";
  import type { Column } from "../../type/column.svelte";
  import {
    is_task_priority,
    recurrence_label,
    TASK_PRIORITIES,
    type Task,
    type TaskPriority,
  } from "../../type/task.svelte";
  import { open_blockers, waiting_tasks } from "../../utils/blocking";
  import { LazyMount } from "../../utils/lazy-mount.svelte";
  import { display_task_color } from "../../utils/task-color";
  import { is_date_only } from "../../utils/task-date-range";
  import UnarchiveTaskDialog from "../archive/unarchive_task_dialog.svelte";
  import LabelBadge from "../label_badge.svelte";
  import Markdown from "../markdown.svelte";
  import ChecklistDisplay from "../task/checklist_display.svelte";
  import ChecklistSummary from "../task/checklist_summary.svelte";
  import DeleteTaskDialog from "../task/delete_task_dialog.svelte";
  import DueBadge from "../task/due_badge.svelte";
  import PriorityIndicator from "../task/priority_indicator.svelte";
  import TaskActionItems from "../task/task_action_items.svelte";
  import ResizeHandle from "../resize_handle.svelte";
  import {
    build_table_rows,
    duration_days,
    TABLE_COLUMN_WIDTH_LIMITS,
    TABLE_COLUMNS,
    TABLE_GROUPS,
    type TableColumn,
    type TableColumnId,
    type TableEntry,
    type TableGroup,
  } from "./table";
  import type { TableViewState } from "./table-state.svelte";

  // Default widths fit the text, so they follow the font size.
  const ACTIONS_WIDTH = $derived(48 * view_preferences.font_scale);
  const default_width = (column: TableColumn) =>
    Math.round(column.width * view_preferences.font_scale);
  // The title and actions stay in view while the columns between them scroll
  // sideways, so their hover color is the row's, made opaque.
  const PINNED_CELL =
    "sticky z-[1] bg-background! group-hover/row:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]!";
  // The title and menu cells hold 1.5rem buttons, so text cells pad a bit more
  // to keep the first lines level.
  const DENSITY_PADDING = {
    compact: { button: "py-0.5", text: "py-1" },
    default: { button: "py-2", text: "py-2.5" },
    comfortable: { button: "py-3.5", text: "py-4" },
  };
  const padding = $derived(
    DENSITY_PADDING[view_preferences.values.table_density],
  );
  // Rows drawn per frame, so a long board does not hold up the switch.
  const RENDER_BATCH = 50;
  const CLOCK_MS = 60_000;

  let {
    view,
    board_id = null,
    columns,
    archives = [],
    search_text = "",
    search_task_ids = null,
    read_only = false,
    onViewTask = () => {},
    onViewArchivedTask = () => {},
    onCopyTaskLink,
    onEditTask = () => {},
    onDuplicateTask = () => {},
    onSaveAsTemplate = () => {},
    onExportTask = () => {},
    onSetPriority = () => {},
    onCompleteTask = () => {},
    onToggleChecklistItem = () => {},
    onArchiveTask = () => {},
    onUnarchiveTask = () => {},
    onDeleteTask = () => {},
  }: {
    view: TableViewState;
    board_id?: number | null;
    columns: Column[];
    archives?: Archive[];
    search_text?: string;
    search_task_ids?: ReadonlySet<string> | null;
    read_only?: boolean;
    onViewTask?: (task: Task) => void;
    onViewArchivedTask?: (task: Task) => void;
    onCopyTaskLink?: (task: Task) => void;
    onEditTask?: (task: Task) => void;
    onDuplicateTask?: (task: Task) => void;
    onSaveAsTemplate?: (task: Task) => void;
    onExportTask?: (task: Task) => void;
    onSetPriority?: (task: Task, priority: TaskPriority | undefined) => void;
    onCompleteTask?: (task: Task) => void;
    onToggleChecklistItem?: (
      task: Task,
      item_id: string,
      completed: boolean,
    ) => void;
    onArchiveTask?: (task: Task) => void;
    onUnarchiveTask?: (column_id: string, task_id: string) => void;
    onDeleteTask?: (task: Task) => void;
  } = $props();

  let now = $state(new Date());
  let scroller = $state<HTMLDivElement | null>(null);
  let viewport_width = $state(0);
  let render_limit = $state(RENDER_BATCH);

  const table = $derived(
    build_table_rows(columns, {
      group: view.group,
      sort: view.sort,
      now,
      archives,
      show_archived: view.show_archived,
      search_text,
      search_task_ids,
    }),
  );
  const visible_rows = $derived(table.rows.slice(0, render_limit));
  const shown_columns = $derived<TableColumn[]>(
    view.column_order
      .filter((id) => !view.hidden_columns.includes(id))
      .map((id) => {
        const column = TABLE_COLUMNS.find((candidate) => candidate.id === id)!;
        return {
          ...column,
          width: view.column_widths[id] ?? default_width(column),
        };
      }),
  );
  const min_width = $derived(
    shown_columns.reduce((sum, column) => sum + column.width, ACTIONS_WIDTH),
  );
  // The title takes the space left over until a column is resized; after that
  // every column keeps its width and the actions column takes the space.
  const title_resized = $derived(view.column_widths.title !== undefined);

  /** The column's width on screen. */
  function shown_width(column: TableColumn): number {
    return column.id === "title" && !title_resized
      ? Math.round(column.width + Math.max(0, viewport_width - min_width))
      : column.width;
  }

  function resize_column(column: TableColumn, width: number, commit: boolean) {
    const id = column.id as TableColumnId;
    if (commit && id === "title" && width === default_width(TABLE_COLUMNS[0])) {
      // Back to taking the space left over.
      view.reset_column_width(id);
      return;
    }
    if (!title_resized) {
      // Pressing the handle without moving it changes nothing.
      if (width === shown_width(column)) {
        return;
      }
      // Otherwise the title would shrink as this column grows, moving its
      // start edge instead of the one being dragged.
      view.set_column_width("title", shown_width(shown_columns[0]), false);
    }
    view.set_column_width(id, width, commit);
  }

  const all_expanded = $derived(
    table.entries.length > 0 &&
      table.entries.every((entry) => view.is_expanded(board_id, entry.key)),
  );

  // Descriptions are costly to render, so expanding every row only renders
  // the details near the visible part of the table.
  const lazy_details = new LazyMount();
  onDestroy(() => lazy_details.destroy());
  // An empty table drops its scroll area; the next one needs new observers.
  $effect(() => {
    if (table.rows.length === 0) {
      lazy_details.destroy();
    }
  });

  $effect(() => {
    if (render_limit >= table.rows.length) {
      return;
    }
    const frame = requestAnimationFrame(() => (render_limit += RENDER_BATCH));
    return () => cancelAnimationFrame(frame);
  });

  // Returns to where this board was left once enough rows are drawn.
  let restore_target = untrack(() =>
    board_id === null ? undefined : remembered_scroll(board_id, "table"),
  );
  $effect(() => {
    const viewport = scroller;
    const complete = render_limit >= table.rows.length;
    if (!viewport || !restore_target) {
      return;
    }
    viewport.scrollLeft = restore_target.x;
    viewport.scrollTop = restore_target.y;
    if (complete || viewport.scrollTop >= restore_target.y - 1) {
      restore_target = undefined;
    }
  });

  $effect(() => {
    const viewport = scroller;
    const id = board_id;
    if (!viewport) {
      return;
    }
    const observer = new ResizeObserver(() => {
      viewport_width = viewport.clientWidth;
    });
    observer.observe(viewport);
    const save = () => {
      if (id !== null && !restore_target) {
        remember_scroll(id, "table", {
          x: viewport.scrollLeft,
          y: viewport.scrollTop,
        });
      }
    };
    viewport.addEventListener("scroll", save, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", save);
    };
  });

  // Due labels and groups follow the clock.
  const refresh_now = () => (now = new Date());
  onMount(() => {
    const timer = setInterval(refresh_now, CLOCK_MS);
    return () => clearInterval(timer);
  });

  // One menu of each kind serves every row.
  let context_open = $state(false);
  let context_entry = $state.raw<TableEntry | null>(null);
  let menu_open = $state(false);
  let menu_entry = $state.raw<TableEntry | null>(null);
  let menu_anchor = $state<HTMLElement | null>(null);
  // Pressing the open menu's button closes the menu before its click lands;
  // that click must not open it again.
  let closed_from: { anchor: Element; at: number } | null = null;

  function open_menu(entry: TableEntry, anchor: HTMLElement) {
    const closed = closed_from;
    closed_from = null;
    if (closed?.anchor === anchor && performance.now() - closed.at < 1000) {
      return;
    }
    menu_entry = entry;
    menu_anchor = anchor;
    menu_open = true;
  }

  function pick_context_entry(event: MouseEvent) {
    const key =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-table-entry]")?.dataset
            .tableEntry
        : undefined;
    context_entry =
      (key && table.entries.find((entry) => entry.key === key)) || null;
    if (!context_entry) {
      // Stopping propagation also skips the document-level handler that hides
      // the WebView's native menu, so suppress it here as well.
      event.preventDefault();
      event.stopPropagation();
    }
  }

  let delete_open = $state(false);
  let delete_target = $state.raw<Task | null>(null);
  let unarchive_open = $state(false);
  let unarchive_target = $state.raw<Task | null>(null);

  function open_entry(entry: TableEntry) {
    if (entry.archived) {
      onViewArchivedTask(entry.task);
    } else {
      onViewTask(entry.task);
    }
  }

  // The whole row expands, except its own controls and text being selected.
  // The chevron does the same for the keyboard.
  function handle_row_click(event: MouseEvent, entry: TableEntry) {
    if (
      (event.target instanceof Element &&
        event.target.closest("button, a, input")) ||
      globalThis.getSelection()?.isCollapsed === false
    ) {
      return;
    }
    view.set_expanded(
      board_id,
      [entry.key],
      !view.is_expanded(board_id, entry.key),
    );
  }

  // Dragging a header moves its column. The title stays first.
  const DRAG_THRESHOLD = 6;
  let column_drag = $state.raw<{
    id: TableColumnId;
    x: number;
    moved: boolean;
    /** The column to drop in front of; null drops at the end. */
    before: TableColumnId | null;
  } | null>(null);
  // Releasing a drag over the header must not also sort by it.
  let suppress_sort = false;

  function start_column_drag(event: PointerEvent, id: TableColumnId) {
    suppress_sort = false;
    if (event.button === 0 && id !== "title") {
      column_drag = { id, x: event.clientX, moved: false, before: id };
    }
  }

  function move_column_drag(
    event: PointerEvent & { currentTarget: HTMLElement },
  ) {
    const drag = column_drag;
    if (
      !drag ||
      (!drag.moved && Math.abs(event.clientX - drag.x) < DRAG_THRESHOLD)
    ) {
      return;
    }
    if (!drag.moved) {
      event.currentTarget.setPointerCapture(event.pointerId);
      suppress_sort = true;
    }
    const heads = event.currentTarget.parentElement?.querySelectorAll(
      "[data-table-column]",
    );
    const next = [...(heads ?? [])].slice(1).find((head) => {
      const box = head.getBoundingClientRect();
      return event.clientX < box.left + box.width / 2;
    });
    column_drag = {
      ...drag,
      moved: true,
      before:
        next instanceof HTMLElement
          ? (next.dataset.tableColumn as TableColumnId)
          : null,
    };
  }

  function end_column_drag() {
    if (column_drag?.moved) {
      view.move_column(column_drag.id, column_drag.before);
    }
    column_drag = null;
  }

  function drop_marker(id: string): string {
    if (!column_drag?.moved) {
      return "";
    }
    if (column_drag.id === id) {
      return "*:opacity-50";
    }
    if (column_drag.before === id) {
      return "before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary";
    }
    return column_drag.before === null && shown_columns.at(-1)?.id === id
      ? "after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-primary"
      : "";
  }

  async function shift_with_key(event: KeyboardEvent, id: TableColumnId) {
    if (
      !event.altKey ||
      (event.key !== "ArrowUp" && event.key !== "ArrowDown")
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const item = event.currentTarget;
    view.shift_column(id, event.key === "ArrowUp" ? -1 : 1);
    // Moving the item in the menu drops its focus.
    await tick();
    if (item instanceof HTMLElement) {
      item.focus();
    }
  }

  function toggle_all() {
    view.set_expanded(
      board_id,
      table.entries.map((entry) => entry.key),
      !all_expanded,
    );
  }

  function column_label(id: TableColumnId): string {
    return {
      title: m.column_sort_field_title,
      column: m.explorer_column,
      priority: m.task_priority,
      due_time: m.task_due_time,
      start_time: m.task_start_time,
      duration: m.table_duration,
      labels: m.task_labels,
      checklist: m.task_checklist,
      waiting: m.task_waiting_on,
      recurrence: m.task_repeat,
      created_time: m.task_created_time,
      completed_time: m.task_completed_time,
    }[id]();
  }

  function group_label(group: TableGroup): string {
    return {
      column: m.explorer_column,
      none: m.focus_group_none,
      priority: m.focus_group_priority,
      due: m.focus_group_due,
    }[group]();
  }

  function has_value(id: TableColumnId, { task, waiting }: TableEntry) {
    switch (id) {
      case "priority":
        return task.priority !== undefined;
      case "due_time":
        return task.due_time !== undefined;
      case "start_time":
        return task.start_time !== undefined;
      case "duration":
        return duration_days(task) !== undefined;
      case "labels":
        return task.labels.length > 0;
      case "checklist":
        return task.items.length > 0;
      case "waiting":
        return waiting > 0;
      case "recurrence":
        return task.recurrence !== undefined;
      case "created_time":
        return task.created_time !== undefined;
      case "completed_time":
        return task.completed_at !== undefined;
      default:
        return true;
    }
  }

  /** Hidden fields the details list; they show the last two in full. */
  function detail_fields(entry: TableEntry): TableColumnId[] {
    return view.column_order.filter(
      (id) =>
        view.hidden_columns.includes(id) &&
        id !== "checklist" &&
        id !== "waiting" &&
        has_value(id, entry),
    );
  }

  function format_time(time: Date, at_midnight: boolean | undefined): string {
    return is_date_only(time, at_midnight)
      ? formatDateTime(time, { dateStyle: "medium" })
      : formatDateTime(time);
  }
</script>

<svelte:window
  onfocus={refresh_now}
  onkeydown={(event) => {
    if (event.key === "Escape") {
      column_drag = null;
    }
  }}
/>

{#snippet field(id: TableColumnId, entry: TableEntry)}
  {@const task = entry.task}
  {#if !has_value(id, entry)}
    <span class="text-muted-foreground" aria-hidden="true">–</span>
  {:else if id === "column"}
    <span class="block truncate" title={entry.column?.name}>
      {entry.column?.name ?? m.explorer_archived()}
    </span>
  {:else if id === "priority" && task.priority}
    <PriorityIndicator priority={task.priority} />
  {:else if id === "due_time" && task.due_time}
    {#if entry.done || entry.archived}
      <!-- Finished tasks are no longer overdue. -->
      {format_time(task.due_time, task.due_at_midnight)}
    {:else}
      <DueBadge
        due_time={task.due_time}
        at_midnight={task.due_at_midnight}
        {now}
      />
    {/if}
  {:else if id === "start_time" && task.start_time}
    {format_time(task.start_time, task.start_at_midnight)}
  {:else if id === "duration"}
    {m.table_duration_days({ count: duration_days(task) ?? 0 })}
  {:else if id === "labels"}
    <div class="flex flex-wrap gap-1">
      {#each task.labels as label (label)}
        <LabelBadge {label} />
      {/each}
    </div>
  {:else if id === "checklist"}
    <ChecklistSummary items={task.items} />
  {:else if id === "waiting"}
    <span
      class="inline-flex items-center gap-1 text-muted-foreground"
      title={m.task_waiting_count({ count: entry.waiting })}
    >
      <HourglassIcon class="size-3.5 shrink-0" />
      <span aria-hidden="true">{formatNumber(entry.waiting)}</span>
      <span class="sr-only">
        {m.task_waiting_count({ count: entry.waiting })}
      </span>
    </span>
  {:else if id === "recurrence"}
    {recurrence_label(task.recurrence)}
  {:else if id === "created_time" && task.created_time}
    {formatDateTime(task.created_time)}
  {:else if id === "completed_time" && task.completed_at}
    {formatDateTime(task.completed_at)}
  {/if}
{/snippet}

{#snippet related_tasks(title: string, tasks: Task[])}
  {#if tasks.length > 0}
    <div>
      <p class="mb-1 text-xs font-medium text-muted-foreground">{title}</p>
      <ul class="space-y-0.5">
        {#each tasks as related (related.id)}
          <li>
            <Button
              variant="link"
              class="h-auto max-w-full justify-start p-0 text-sm font-normal"
              onclick={() => onViewTask(related)}
            >
              <span class="truncate">{related.title || m.task_untitled()}</span>
            </Button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
{/snippet}

{#snippet details(entry: TableEntry)}
  {@const task = entry.task}
  {@const fields = detail_fields(entry)}
  {@const blockers =
    entry.archived || entry.done ? [] : open_blockers(task, columns)}
  {@const waiting = entry.archived ? [] : waiting_tasks(task, columns)}
  <div class="flex flex-col gap-5 @3xl:flex-row @3xl:gap-8">
    <div class="min-w-0 flex-1 break-normal [overflow-wrap:anywhere]">
      <p class="mb-1 text-xs font-medium text-muted-foreground">
        {m.task_description()}
      </p>
      {#if task.description.trim()}
        <Markdown md={task.description} compact />
      {:else}
        <p class="text-muted-foreground">{m.task_description_empty()}</p>
      {/if}
    </div>
    {#if
      fields.length > 0 ||
      task.items.length > 0 ||
      blockers.length > 0 ||
      waiting.length > 0
    }
      <div class="min-w-0 space-y-4 @3xl:w-80 @3xl:shrink-0">
        {#if fields.length > 0}
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
            {#each fields as id (id)}
              <dt class="text-muted-foreground">{column_label(id)}</dt>
              <dd class="min-w-0">{@render field(id, entry)}</dd>
            {/each}
          </dl>
        {/if}
        <ChecklistDisplay
          items={task.items}
          onToggleItem={
            read_only || entry.archived
              ? undefined
              : (item_id, completed) =>
                  onToggleChecklistItem(task, item_id, completed)
          }
        />
        {@render related_tasks(m.task_waiting_on(), blockers)}
        {@render related_tasks(m.task_waited_on_by(), waiting)}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet menu_items(
  menu: typeof DropdownMenu | typeof ContextMenu,
  entry: TableEntry,
)}
  {@const task = entry.task}
  {@const editable = !read_only && !entry.archived}
  <TaskActionItems
    context={menu === ContextMenu}
    onView={() => open_entry(entry)}
    onCopyLink={onCopyTaskLink && (() => onCopyTaskLink(task))}
    onEdit={editable ? () => onEditTask(task) : undefined}
    onComplete={
      editable && !entry.done ? () => onCompleteTask(task) : undefined
    }
    onArchive={editable ? () => onArchiveTask(task) : undefined}
    onDelete={
      editable
        ? () => {
            delete_target = task;
            delete_open = true;
          }
        : undefined
    }
  >
    {#snippet extra()}
      {#if editable}
        <menu.Sub>
          <menu.SubTrigger><GaugeIcon />{m.task_priority()}</menu.SubTrigger>
          <menu.SubContent class="min-w-36">
            <menu.RadioGroup
              value={task.priority ?? "none"}
              onValueChange={(value) =>
                onSetPriority(task, is_task_priority(value) ? value : undefined)
              }
            >
              {#each [...TASK_PRIORITIES].reverse() as priority (priority)}
                <menu.RadioItem value={priority}>
                  <PriorityIndicator {priority} />
                </menu.RadioItem>
              {/each}
              <menu.RadioItem value="none">
                {m.task_priority_none()}
              </menu.RadioItem>
            </menu.RadioGroup>
          </menu.SubContent>
        </menu.Sub>
        <menu.Item onclick={() => onDuplicateTask(task)}>
          <CopyIcon />{m.task_duplicate_action()}
        </menu.Item>
        <menu.Item onclick={() => onSaveAsTemplate(task)}>
          <LayoutTemplateIcon />{m.task_template_save()}
        </menu.Item>
        <menu.Item onclick={() => onExportTask(task)}>
          <Share2Icon />{m.task_share()}
        </menu.Item>
      {:else if entry.archived && !read_only}
        <menu.Item
          onclick={() => {
            unarchive_target = task;
            unarchive_open = true;
          }}
        >
          <UndoIcon />{m.calendar_unarchive()}
        </menu.Item>
      {/if}
    {/snippet}
  </TaskActionItems>
{/snippet}

<section
  class="flex h-full min-h-0 min-w-0 flex-col"
  aria-label={m.table_label()}
>
  <header
    class="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b bg-background px-5 py-4"
  >
    <div class="min-w-0">
      <div class="flex items-center gap-2">
        <TableIcon class="size-5 text-muted-foreground" />
        <h2 class="text-xl font-semibold tracking-tight">
          {m.workspace_table()}
        </h2>
      </div>
      <p class="mt-1 text-sm font-medium">
        {m.table_summary({ count: table.entries.length })}
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={table.entries.length === 0}
        onclick={toggle_all}
      >
        {#if all_expanded}
          <ChevronsDownUpIcon />{m.table_collapse_all()}
        {:else}
          <ChevronsUpDownIcon />{m.table_expand_all()}
        {/if}
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button {...props} variant="outline" size="sm">
              <LayersIcon />
              {m.focus_group()}
              <Badge variant="secondary">{group_label(view.group)}</Badge>
            </Button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="min-w-40">
          <DropdownMenu.RadioGroup bind:value={view.group}>
            {#each TABLE_GROUPS as group (group)}
              <DropdownMenu.RadioItem value={group}>
                {group_label(group)}
              </DropdownMenu.RadioItem>
            {/each}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button {...props} variant="outline" size="sm">
              <SlidersHorizontalIcon />
              {m.calendar_display()}
            </Button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="min-w-48">
          <DropdownMenu.CheckboxItem
            bind:checked={view.show_archived}
            closeOnSelect={false}
          >
            {m.calendar_show_archived()}
          </DropdownMenu.CheckboxItem>
          <DropdownMenu.Separator />
          <RowDensityMenu
            preference="table_density"
            label={m.table_row_density()}
          />
          <DropdownMenu.Separator />
          <DropdownMenu.Group>
            <DropdownMenu.GroupHeading>
              {m.table_fields()}
            </DropdownMenu.GroupHeading>
            {#each view.column_order as id (id)}
              {#if id !== "title"}
                <DropdownMenu.CheckboxItem
                  closeOnSelect={false}
                  bind:checked={
                    () => !view.hidden_columns.includes(id),
                    (shown) => view.set_column_shown(id, shown)
                  }
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                  onkeydown={(event) => void shift_with_key(event, id)}
                >
                  {column_label(id)}
                </DropdownMenu.CheckboxItem>
              {/if}
            {/each}
            <p class="max-w-56 px-2 py-1.5 text-xs text-muted-foreground">
              {m.table_reorder_hint()}
            </p>
          </DropdownMenu.Group>
          {#if Object.keys(view.column_widths).length > 0}
            <DropdownMenu.Separator />
            <DropdownMenu.Item onclick={() => view.reset_column_widths()}>
              {m.table_reset_column_widths()}
            </DropdownMenu.Item>
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
  </header>

  {#if table.rows.length === 0}
    <Empty.Root class="min-h-0 flex-1">
      <Empty.Header>
        <Empty.Media variant="icon">
          {#if search_text.trim()}<SearchXIcon />{:else}<TableIcon />{/if}
        </Empty.Media>
        <Empty.Title>
          {search_text.trim()
            ? m.explorer_no_matching()
            : m.table_empty_title()}
        </Empty.Title>
        {#if !search_text.trim()}
          <Empty.Description>{m.table_empty_description()}</Empty.Description>
        {/if}
      </Empty.Header>
    </Empty.Root>
  {:else}
    <ScrollArea
      bind:viewport={scroller}
      class="min-h-0 flex-1"
      orientation="both"
    >
      <ContextMenu.Root bind:open={context_open}>
        <ContextMenu.Trigger
          class="relative block select-text"
          oncontextmenucapture={pick_context_entry}
        >
          <!-- Not Table.Root: its own scroll area would keep the header from
               sticking to this one. -->
          <table
            class="w-full table-fixed text-sm"
            style:min-width={`${min_width}px`}
            aria-label={m.table_label()}
          >
            <colgroup>
              {#each shown_columns as column (column.id)}
                <col
                  style:width={
                    column.id === "title" && !title_resized
                      ? undefined
                      : `${column.width}px`
                  }
                />
              {/each}
              <col
                style:width={title_resized ? undefined : `${ACTIONS_WIDTH}px`}
              />
            </colgroup>
            <!-- Row hover would make the header translucent over the rows
                 scrolled behind it, so its background is forced. -->
            <Table.Header>
              <Table.Row>
                {#each shown_columns as column (column.id)}
                  {@const active =
                    column.sort_field !== undefined &&
                    view.sort?.field === column.sort_field}
                  {@const label = column_label(column.id as TableColumnId)}
                  <Table.Head
                    data-table-column={column.id}
                    class={`sticky top-0 z-10 bg-background! shadow-[inset_0_-1px_0_var(--border)] select-none first:left-0 first:z-20 first:ps-5 ${column.id === "title" ? "" : "cursor-grab"} ${drop_marker(column.id)}`}
                    onpointerdown={(event) =>
                      start_column_drag(event, column.id as TableColumnId)
                    }
                    onpointermove={move_column_drag}
                    onpointerup={end_column_drag}
                    onpointercancel={() => (column_drag = null)}
                    aria-sort={
                      active
                        ? view.sort?.direction === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                  >
                    {#if column.sort_field}
                      {@const sort_field = column.sort_field}
                      <Button
                        variant="ghost"
                        size="sm"
                        class="-ms-2 h-7 max-w-full gap-1 px-2"
                        onclick={() => {
                          if (!suppress_sort) {
                            view.cycle_sort(sort_field);
                          }
                          suppress_sort = false;
                        }}
                      >
                        <span class="truncate">{label}</span>
                        {#if !active}
                          <ChevronsUpDownIcon
                            class="size-3.5 text-muted-foreground"
                          />
                        {:else if view.sort?.direction === "asc"}
                          <ArrowUpIcon class="size-3.5" />
                        {:else}
                          <ArrowDownIcon class="size-3.5" />
                        {/if}
                      </Button>
                    {:else}
                      <span class="block truncate">{label}</span>
                    {/if}
                    <ResizeHandle
                      width={shown_width(column)}
                      bounds={{
                        ...TABLE_COLUMN_WIDTH_LIMITS,
                        default: default_width(
                          TABLE_COLUMNS.find(
                            (candidate) => candidate.id === column.id,
                          )!,
                        ),
                      }}
                      label={m.table_resize_column({ name: label })}
                      class="end-0 justify-end"
                      onresize={(width, commit) =>
                        resize_column(column, width, commit)
                      }
                    />
                  </Table.Head>
                {/each}
                <Table.Head
                  class="sticky top-0 right-0 z-20 bg-background! shadow-[inset_0_-1px_0_var(--border)]"
                >
                  <span class="sr-only">{m.task_menu()}</span>
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each visible_rows as row (row.key)}
                {#if row.kind === "group"}
                  <Table.Row class="bg-muted">
                    <th
                      scope="colgroup"
                      colspan={shown_columns.length + 1}
                      class="p-0 text-start text-xs font-semibold"
                    >
                      <div
                        class="sticky left-0 flex w-fit max-w-full items-center gap-2 px-5 py-2"
                      >
                        <span class="truncate">{row.label}</span>
                        <span class="tabular-nums text-muted-foreground">
                          {formatNumber(row.count)}
                        </span>
                      </div>
                    </th>
                  </Table.Row>
                {:else}
                  {@render task_row(row.entry)}
                {/if}
              {/each}
            </Table.Body>
          </table>
        </ContextMenu.Trigger>
        <ContextMenu.Content class="min-w-44">
          {#if context_entry}
            {@render menu_items(ContextMenu, context_entry)}
          {/if}
        </ContextMenu.Content>
      </ContextMenu.Root>
    </ScrollArea>
  {/if}
</section>

{#snippet task_row(entry: TableEntry)}
  {@const task = entry.task}
  {@const title = task.title || m.task_untitled()}
  {@const expanded = view.is_expanded(board_id, entry.key)}
  {@const details_id = `table-details-${entry.key.replace(":", "-")}`}
  <Table.Row
    data-table-entry={entry.key}
    class={`group/row cursor-pointer ${expanded ? "border-b-0" : ""}`}
    onclick={(event: MouseEvent) => handle_row_click(event, entry)}
  >
    {#each shown_columns as column (column.id)}
      {#if column.id === "title"}
        <Table.Cell
          class={`left-0 ps-3 align-top whitespace-normal ${padding.button} ${PINNED_CELL}`}
        >
          <div class="flex items-start gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              class="size-6 shrink-0 text-muted-foreground"
              aria-expanded={expanded}
              aria-controls={expanded ? details_id : undefined}
              aria-label={m.table_details({ name: title })}
              onclick={() =>
                view.set_expanded(board_id, [entry.key], !expanded)
              }
            >
              <ChevronRightIcon
                class={`size-4 transition-transform ${expanded ? "rotate-90" : ""}`}
              />
            </Button>
            <span
              class={`min-w-0 py-0.5 font-medium [overflow-wrap:anywhere] ${entry.archived ? "text-muted-foreground line-through" : ""}`}
              style:color={
                entry.archived ? undefined : display_task_color(task.color)
              }
            >
              {title}
            </span>
            {#if task.pinned}
              <PinIcon
                class="mt-1 size-3.5 shrink-0 fill-current text-muted-foreground"
              />
            {/if}
          </div>
        </Table.Cell>
      {:else}
        <Table.Cell class={`align-top whitespace-normal ${padding.text}`}>
          {@render field(column.id as TableColumnId, entry)}
        </Table.Cell>
      {/if}
    {/each}
    <Table.Cell
      class={`right-0 text-end align-top ${padding.button} ${PINNED_CELL}`}
    >
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-6 text-muted-foreground"
        aria-label={m.task_menu()}
        title={m.task_menu()}
        aria-haspopup="menu"
        aria-expanded={menu_open && menu_entry?.key === entry.key}
        onclick={(event) => open_menu(entry, event.currentTarget)}
      >
        <EllipsisIcon class="size-4" />
      </Button>
    </Table.Cell>
  </Table.Row>
  {#if expanded}
    <tr id={details_id} data-table-entry={entry.key} class="border-b">
      <td colspan={shown_columns.length + 1} class="p-0">
        <!-- As wide as the visible table, so text wraps in view however far
             the columns scroll sideways. -->
        <div
          class="@container sticky left-0"
          style:width={viewport_width ? `${viewport_width}px` : "100%"}
        >
          {#if lazy_details.is_mounted(entry.key)}
            <div
              class="ps-12 pe-5 pt-1 pb-5"
              {@attach lazy_details.item(entry.key)}
            >
              {@render details(entry)}
            </div>
          {:else}
            <div
              style:height={`${lazy_details.height(entry.key) ?? 120}px`}
              {@attach lazy_details.placeholder(entry.key)}
            ></div>
          {/if}
        </div>
      </td>
    </tr>
  {/if}
{/snippet}

<DropdownMenu.Root bind:open={menu_open}>
  <DropdownMenu.Content
    align="end"
    class="min-w-44"
    customAnchor={menu_anchor}
    onInteractOutside={(event) => {
      if (
        menu_anchor &&
        event.target instanceof Node &&
        menu_anchor.contains(event.target)
      ) {
        closed_from = { anchor: menu_anchor, at: performance.now() };
      }
    }}
    onCloseAutoFocus={(event) => {
      // Without a trigger, focus returns to the row's menu button.
      event.preventDefault();
      menu_anchor?.focus();
    }}
  >
    {#if menu_entry}
      {@render menu_items(DropdownMenu, menu_entry)}
    {/if}
  </DropdownMenu.Content>
</DropdownMenu.Root>

{#if !read_only}
  <DeleteTaskDialog
    bind:open={delete_open}
    task_title={delete_target?.title}
    onConfirm={() => {
      if (delete_target) {
        onDeleteTask(delete_target);
      }
    }}
  />
  <UnarchiveTaskDialog
    bind:open={unarchive_open}
    task={unarchive_target}
    {columns}
    onConfirm={onUnarchiveTask}
  />
{/if}
