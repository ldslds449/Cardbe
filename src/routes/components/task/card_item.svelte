<script lang="ts">
  import TaskActionItems from "../task/task_action_items.svelte";
  import { m } from "#lib/paraglide/messages.js";
  import { desktop_widgets } from "#lib/desktop-widget.svelte.js";
  import PanelsTopLeftIcon from "@lucide/svelte/icons/panels-top-left";
  import "#lib/i18n/locale.svelte.js";
  import { formatNumber } from "#lib/i18n/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as ContextMenu from "#lib/components/ui/context-menu/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { useSortable } from "@dnd-kit-svelte/svelte/sortable";
  import type { Attachment } from "svelte/attachments";

  import CalendarArrowUpIcon from "@lucide/svelte/icons/calendar-arrow-up";
  import CalendarPlusIcon from "@lucide/svelte/icons/calendar-plus";
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import ChevronUpIcon from "@lucide/svelte/icons/chevron-up";
  import ClockIcon from "@lucide/svelte/icons/clock";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import HourglassIcon from "@lucide/svelte/icons/hourglass";
  import LayoutTemplateIcon from "@lucide/svelte/icons/layout-template";
  import EllipsisIcon from "@lucide/svelte/icons/ellipsis";
  import CircleAlertIcon from "@lucide/svelte/icons/circle-alert";
  import Repeat2Icon from "@lucide/svelte/icons/repeat-2";
  import Share2Icon from "@lucide/svelte/icons/share-2";
  import PinIcon from "@lucide/svelte/icons/pin";
  import PictureInPicture2Icon from "@lucide/svelte/icons/picture-in-picture-2";
  import MoveRightIcon from "@lucide/svelte/icons/move-right";
  import SunIcon from "@lucide/svelte/icons/sun";
  import WorkflowIcon from "@lucide/svelte/icons/workflow";
  import GaugeIcon from "@lucide/svelte/icons/gauge";
  import CircleCheckIcon from "@lucide/svelte/icons/circle-check";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import SquareCheckIcon from "@lucide/svelte/icons/square-check";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import MoveTaskDialog from "../dialog/move_task_dialog.svelte";
  import { cn } from "#lib/utils.js";

  import {
    is_task_priority,
    recurrence_label,
    TASK_PRIORITIES,
    type Task,
    type TaskPriority,
  } from "../../type/task.svelte";
  import { tab_label, type FlowTab } from "../flow/flow";
  import { display_task_color } from "../../utils/task-color";
  import { is_date_only } from "../../utils/task-date-range";
  import {
    DEFAULT_HIDDEN_CARD_FIELDS,
    type CardField,
    type Density,
  } from "../../view-preferences.svelte";
  import Markdown from "../markdown.svelte";
  import CollapsibleBlock from "../collapsible_block.svelte";
  import { markdown_stats } from "../../utils/markdown-outline";
  import LabelBadge from "../label_badge.svelte";
  import PriorityIndicator from "./priority_indicator.svelte";
  import ChecklistDisplay from "./checklist_display.svelte";
  import DeleteTaskDialog from "./delete_task_dialog.svelte";
  import { due_label, due_label_class, short_date } from "./due-label";
  import {
    claim_context_menu,
    release_context_menu,
  } from "./exclusive-context-menu";

  const DENSITY_CLASSES: Record<
    Density,
    { card: string; inset: string; actions: string }
  > = {
    compact: {
      card: "my-0.75 gap-1.5 py-2.25",
      inset: "px-3.5",
      actions: "top-1.5 right-2.5",
    },
    default: {
      card: "my-1 gap-2 py-3",
      inset: "px-4",
      actions: "top-2 right-3",
    },
    comfortable: {
      card: "my-2 gap-3 py-4",
      inset: "px-5",
      actions: "top-3 right-4",
    },
  };

  const TITLE_CLAMP_CLASSES = {
    1: "line-clamp-1",
    2: "line-clamp-2",
    3: "line-clamp-3",
  };

  interface CardItemProps {
    task: Task;
    index: number;
    group?: string | number;
    data?: { group: string | number };
    expand_content: boolean;
    content_open?: boolean;
    onToggleContent?: () => void;
    read_only?: boolean;
    onViewTask: () => void;
    onCopyLink?: () => void;
    onEditTask: () => void;
    onDuplicateTask: () => void;
    onSaveAsTemplate?: () => void;
    onExportTask?: () => void;
    onDeleteTask: () => void;
    onArchiveTask: () => void;
    onTogglePin?: () => void;
    /** Checks a checklist item from the card; omit when it is read-only. */
    onToggleChecklistItem?: (item_id: string, completed: boolean) => void;
    onFloatTask?: () => void;
    onDesktopTask?: () => void;
    onLoadFlowTabs?: () => Promise<FlowTab[] | null>;
    onAddToFlow?: (tab: FlowTab) => void;
    onAddToPlan?: () => void;
    onSetPriority?: (priority: TaskPriority | undefined) => void;
    /** Whether the card is in the board's done column. */
    done?: boolean;
    onComplete?: () => void;
    /** Asks where to move a done task back to. */
    onReopen?: () => void;
    /** Open tasks of the board this one still waits on. */
    waiting_count?: number;
    selected?: boolean;
    selecting?: boolean;
    onSelect?: (event: MouseEvent | null) => void;
    density?: Density;
    /** Left off the card even when the task has them. */
    hidden_fields?: readonly CardField[];
    /** Cuts longer titles; omit to show them whole. */
    title_lines?: 1 | 2 | 3;
    /** Unfinished checklist items listed when expanded; 0 keeps the progress. */
    checklist_limit?: number;
    /** Pixels of the description shown when expanded, before it is cut. */
    description_height?: number;
    /** Attached to the card element, e.g. to window a long column. */
    attach?: Attachment<HTMLElement>;
  }

  let {
    task,
    index,
    group,
    data,
    expand_content,
    content_open = false,
    onToggleContent,
    read_only = false,
    onViewTask = () => {},
    onCopyLink,
    onEditTask = () => {},
    onDuplicateTask = () => {},
    onSaveAsTemplate,
    onExportTask = () => {},
    onDeleteTask = () => {},
    onArchiveTask = () => {},
    onTogglePin,
    onToggleChecklistItem,
    onFloatTask,
    onDesktopTask,
    onLoadFlowTabs,
    onAddToFlow,
    onAddToPlan,
    onSetPriority,
    done = false,
    onComplete,
    onReopen,
    waiting_count = 0,
    selected = false,
    selecting = false,
    onSelect,
    density = "default",
    hidden_fields = DEFAULT_HIDDEN_CARD_FIELDS,
    title_lines,
    checklist_limit = 5,
    description_height = 160,
    attach,
  }: CardItemProps = $props();

  const density_classes = $derived(DENSITY_CLASSES[density]);
  const shows = (field: CardField) => !hidden_fields.includes(field);

  const { ref, isDragging, isDropTarget } = useSortable({
    id: () => task.id,
    index: () => index,
    type: "item",
    accept: "item",
    group: () => group,
    data: () => data,
    disabled: () => read_only,
  });

  let prevent_menu_focus_restore = false;
  let context_menu_open = $state(false);
  const close_context_menu = () => (context_menu_open = false);

  function handle_context_menu_open(open: boolean) {
    if (open) {
      claim_context_menu(close_context_menu);
    } else {
      release_context_menu(close_context_menu);
    }
    void load_flow_tabs(open);
  }

  $effect(() => () => release_context_menu(close_context_menu));

  function restore_menu_focus(event: Event) {
    if (prevent_menu_focus_restore) {
      event.preventDefault();
    }
    prevent_menu_focus_restore = false;
  }
  const shows_checklist = $derived(task.items.length > 0 && shows("checklist"));
  const has_description = $derived(
    task.description.trim().length > 0 && shows("description"),
  );
  const expanded = $derived(expand_content || content_open);
  let has_expandable_content = $derived(
    (shows_checklist && checklist_limit > 0) || has_description,
  );
  // Buttons in the top-right corner: content toggle, menu, and pin. Each is
  // 1.5rem wide with 0.25rem gaps; the group sits 0.25rem past the title.
  // Room for the toggle depends only on the task: hiding its content in the
  // display settings must not wrap the title differently.
  let header_button_count = $derived(
    read_only
      ? 0
      : 1 +
          (onTogglePin ? 1 : 0) +
          (onToggleContent &&
          !expand_content &&
          (task.items.length > 0 || task.description.trim().length > 0)
            ? 1
            : 0),
  );
  let description_length = $derived(
    markdown_stats(task.description.trim()).characters,
  );
  let delete_confirm_open = $state(false);
  let move_dialog_open = $state(false);
  // Loaded when the menu opens; a single tab is added without a submenu.
  let flow_tabs = $state.raw<FlowTab[] | null>(null);
  async function load_flow_tabs(open: boolean) {
    if (open && !read_only && onLoadFlowTabs) {
      flow_tabs = null;
      flow_tabs = await onLoadFlowTabs();
    }
  }
  let due_metadata = $derived(
    task.due_time
      ? due_label(task.due_time, new Date(), task.due_at_midnight)
      : undefined,
  );
  const start_text = $derived(
    task.start_time && shows("start")
      ? short_date(
          task.start_time,
          new Date(),
          !is_date_only(task.start_time, task.start_at_midnight),
        )
      : undefined,
  );
  const created_text = $derived(
    task.created_time && shows("created")
      ? short_date(task.created_time, new Date(), false)
      : undefined,
  );

  // Ctrl/Cmd or Shift starts a selection; once one exists, plain clicks extend it.
  function is_select_click(event: MouseEvent) {
    return (
      onSelect !== undefined &&
      (event.ctrlKey || event.metaKey || event.shiftKey || selecting) &&
      !(
        event.target instanceof Element &&
        event.target.closest("button, a, input, label")
      )
    );
  }

  function handle_select_click(event: MouseEvent) {
    if (is_select_click(event)) {
      event.preventDefault();
      onSelect?.(event);
    }
  }

  // dnd-kit makes the card focusable, and Chromium treats a held Ctrl/Shift as
  // keyboard input, so focusing on mousedown would flash a focus ring.
  function handle_select_mousedown(event: MouseEvent) {
    if (event.button === 0 && is_select_click(event)) {
      event.preventDefault();
    }
  }
</script>

{#snippet title_text()}
  {#if header_button_count > 0}
    <!-- Only the first line, beside the hover buttons, leaves room for them. -->
    <span
      aria-hidden="true"
      class="float-right h-[1em]"
      style:width="{header_button_count * 1.75 - 0.25}rem"
    ></span>
  {/if}
  {task.title}
{/snippet}

<ContextMenu.Root
  bind:open={context_menu_open}
  onOpenChange={handle_context_menu_open}
>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <ContextMenu.Trigger
    data-task-card
    class="group relative max-w-full select-none overflow-hidden outline-none"
    {@attach ref}
    {@attach attach}
    ondblclick={read_only || selecting ? undefined : onViewTask}
  >
    <Card.Root
      data-task-card-surface
      data-selected={selected || undefined}
      class={cn(
        // Dragging makes the wrapper focusable; its square outline is
        // replaced by the rounded card's border.
        "relative w-full border-2 transition-[border-color,box-shadow] duration-150 hover:border-muted-foreground/40 hover:shadow-sm group-focus-visible:border-ring",
        density_classes.card,
        read_only && "cursor-pointer",
        selected && "border-primary bg-primary/5 hover:border-primary",
      )}
      role={read_only ? "button" : undefined}
      tabindex={read_only ? 0 : undefined}
      onclick={read_only ? onViewTask : handle_select_click}
      onmousedown={read_only ? undefined : handle_select_mousedown}
      onkeydown={
        read_only
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onViewTask();
              }
            }
          : undefined
      }
    >
      <Card.Header class={cn("w-full", density_classes.inset)}>
        <Card.Title
          class="break-normal [overflow-wrap:anywhere]"
          style="color: {display_task_color(task.color)};"
        >
          {#if title_lines}
            <!-- The inner block lets the spacer float, which it can't as a
                 direct child of the clamped box. -->
            <div
              class={cn("leading-snug", TITLE_CLAMP_CLASSES[title_lines])}
              title={task.title}
            >
              <div>{@render title_text()}</div>
            </div>
          {:else}
            {@render title_text()}
          {/if}
        </Card.Title>
        <!-- Priority leads, then the tasks it waits on and the due date (with
             its repeat); the description size comes last as secondary
             information. -->
        <Card.Description class="flex flex-wrap items-center gap-x-2 gap-y-1">
          {#if read_only && task.pinned}
            <span
              class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <PinIcon class="size-3.5 fill-current" />
            </span>
          {/if}
          {#if task.priority && shows("priority")}
            <PriorityIndicator priority={task.priority} />
          {/if}
          {#if waiting_count > 0 && shows("waiting")}
            <span
              class="inline-flex items-center gap-1 text-xs text-muted-foreground"
              title={m.task_waiting_count({ count: waiting_count })}
            >
              <HourglassIcon class="size-3.5 shrink-0" />
              <span aria-hidden="true">{formatNumber(waiting_count)}</span>
              <span class="sr-only">
                {m.task_waiting_count({ count: waiting_count })}
              </span>
            </span>
          {/if}
          {#if start_text}
            <span
              class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              title={m.task_start_time()}
            >
              <CalendarArrowUpIcon class="size-3.5 shrink-0" />
              <span class="sr-only">{m.task_start_time()}</span>
              <span>{start_text}</span>
            </span>
          {/if}
          {#if due_metadata && shows("due")}
            <span
              class={`inline-flex items-center gap-1.5 text-xs ${due_label_class(
                due_metadata.status,
              )}`}
            >
              {#if due_metadata.status === "overdue"}
                <CircleAlertIcon class="size-3.5 shrink-0" />
              {:else}
                <ClockIcon class="size-3.5 shrink-0" />
              {/if}
              <span>{due_metadata.text}</span>
              {#if task.recurrence && shows("recurrence")}
                <span
                  class="inline-flex text-muted-foreground"
                  title={recurrence_label(task.recurrence)}
                >
                  <Repeat2Icon class="size-3.5 shrink-0" />
                  <span class="sr-only">
                    {recurrence_label(task.recurrence)}
                  </span>
                </span>
              {/if}
            </span>
          {:else if task.recurrence && shows("recurrence")}
            <span
              class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <Repeat2Icon class="size-3.5 shrink-0" />
              <span>{recurrence_label(task.recurrence)}</span>
            </span>
          {/if}
          {#if created_text}
            <span
              class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              title={m.task_created_time()}
            >
              <CalendarPlusIcon class="size-3.5 shrink-0" />
              <span class="sr-only">{m.task_created_time()}</span>
              <span>{created_text}</span>
            </span>
          {/if}
          {#if
            description_length > 0 &&
            shows("description_length") &&
            !(has_description && expanded)
          }
            <span
              class="inline-flex items-center gap-1 text-xs text-muted-foreground"
              title={m.task_description_length({ count: description_length })}
            >
              <FileTextIcon class="size-3.5 shrink-0" />
              <span class="sr-only">
                {m.task_description_length({
                  count: description_length,
                })}
              </span>
              <span aria-hidden="true">{formatNumber(description_length)}</span>
            </span>
          {/if}
        </Card.Description>
      </Card.Header>
      {#if !read_only}
        <div
          class={cn(
            "absolute z-20 flex items-start gap-1",
            density_classes.actions,
          )}
          ondblclick={(event) => event.stopPropagation()}
        >
          {#if onToggleContent && has_expandable_content && !expand_content}
            <Button
              variant="ghost"
              size="icon-sm"
              class="size-6 text-muted-foreground hover:bg-muted/50 hover:text-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              aria-label={content_open ? m.task_collapse() : m.task_expand()}
              title={content_open ? m.task_collapse() : m.task_expand()}
              onpointerup={(event) => event.currentTarget.blur()}
              onclick={() => {
                onToggleContent?.();
              }}
            >
              {#if content_open}
                <ChevronUpIcon class="size-4" />
              {:else}
                <ChevronDownIcon class="size-4" />
              {/if}
            </Button>
          {/if}
          <div class="flex flex-row-reverse items-center gap-1">
            <DropdownMenu.Root onOpenChange={load_flow_tabs}>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon-sm"
                    class="size-6 text-muted-foreground hover:bg-muted/50 hover:text-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                    aria-label={m.task_menu()}
                    title={m.task_menu()}
                  >
                    <EllipsisIcon class="size-4" />
                  </Button>
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content
                align="end"
                class="min-w-36"
                onCloseAutoFocus={restore_menu_focus}
              >
                {@render menu_items(false)}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            {#if onTogglePin}
              <Button
                variant="ghost"
                size="icon-sm"
                class="size-6 text-muted-foreground hover:bg-muted/50 hover:text-foreground opacity-0 transition-opacity aria-pressed:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
                aria-label={task.pinned ? m.task_unpin() : m.task_pin()}
                aria-pressed={task.pinned ?? false}
                title={task.pinned ? m.task_unpin() : m.task_pin()}
                onclick={(event) => {
                  if (event.detail > 0) {
                    event.currentTarget.blur();
                  }
                  onTogglePin();
                }}
              >
                <PinIcon class="size-3.5 {task.pinned ? '' : 'rotate-45'}" />
              </Button>
            {/if}
          </div>
        </div>
      {/if}
      {#if shows_checklist || (has_description && expanded)}
        <Card.Content
          class={cn(
            "w-full break-normal [overflow-wrap:anywhere] text-muted-foreground",
            density_classes.inset,
          )}
        >
          {#if shows_checklist}
            <ChecklistDisplay
              items={task.items}
              show_items={expanded && checklist_limit > 0}
              preview_limit={checklist_limit}
              onToggleItem={read_only ? undefined : onToggleChecklistItem}
            />
          {/if}
          <!-- Not a Collapsible: it measures each card on mount, with no animation to size. -->
          {#if has_description && expanded}
            <div
              class={
                shows_checklist
                  ? "mt-3 rounded-md bg-muted/40 px-3 py-2"
                  : "rounded-md bg-muted/40 px-3 py-2"
              }
            >
              <CollapsibleBlock
                max_height={description_height}
                expand_label={m.markdown_show_all()}
                collapse_label={m.markdown_show_less()}
              >
                <Markdown md={task.description} compact />
              </CollapsibleBlock>
            </div>
          {/if}
        </Card.Content>
      {/if}
      {#if task.labels.length > 0 && shows("labels")}
        <Card.Footer class={density_classes.inset}>
          <div class="flex flex-wrap gap-1.5 w-full">
            {#each task.labels as lbl (lbl)}
              <LabelBadge label={lbl} />
            {/each}
          </div>
        </Card.Footer>
      {/if}
    </Card.Root>

    {#if !read_only}
      <DeleteTaskDialog
        bind:open={delete_confirm_open}
        task_title={task.title}
        onConfirm={onDeleteTask}
      />
    {/if}
  </ContextMenu.Trigger>
  <ContextMenu.Content class="min-w-36" onCloseAutoFocus={restore_menu_focus}>
    {@render menu_items(true)}
  </ContextMenu.Content>
</ContextMenu.Root>

{#snippet menu_items(context: boolean)}
  {@const Item = context ? ContextMenu.Item : DropdownMenu.Item}
  {@const Sub = context ? ContextMenu.Sub : DropdownMenu.Sub}
  {@const SubTrigger = context
    ? ContextMenu.SubTrigger
    : DropdownMenu.SubTrigger}
  {@const SubContent = context
    ? ContextMenu.SubContent
    : DropdownMenu.SubContent}
  {@const RadioGroup = context
    ? ContextMenu.RadioGroup
    : DropdownMenu.RadioGroup}
  {@const RadioItem = context ? ContextMenu.RadioItem : DropdownMenu.RadioItem}
  {@const Separator = context ? ContextMenu.Separator : DropdownMenu.Separator}
  {@const has_status =
    (done && onReopen) || (!done && onComplete) || onSetPriority}
  {@const has_widget = onDesktopTask && desktop_widgets.supported}
  <!-- Everyday actions stay on the first level; occasional ones are grouped
    under More actions, between Archive and Delete. -->
  <TaskActionItems
    {context}
    onView={onViewTask}
    {onCopyLink}
    onEdit={read_only ? undefined : onEditTask}
    onArchive={
      read_only
        ? undefined
        : () => {
            // The archived trigger disappears; avoid restoring focus to it.
            prevent_menu_focus_restore = true;
            onArchiveTask();
          }
    }
    onDelete={read_only ? undefined : () => (delete_confirm_open = true)}
  >
    {#snippet extra()}
      {#if !read_only}
        {#if has_status}<Separator />{/if}
        {#if done && onReopen}
          <Item onclick={onReopen}>
            <RotateCcwIcon />
            {m.task_reopen_action()}
          </Item>
        {:else if !done && onComplete}
          <Item
            onclick={() => {
              prevent_menu_focus_restore = true;
              onComplete();
            }}
          >
            <CircleCheckIcon />
            {m.task_complete()}
          </Item>
        {/if}
        {#if onSetPriority}
          <Sub>
            <SubTrigger>
              <GaugeIcon />
              {m.task_priority()}
            </SubTrigger>
            <SubContent class="min-w-36">
              <RadioGroup
                value={task.priority ?? "none"}
                onValueChange={(value) =>
                  onSetPriority(is_task_priority(value) ? value : undefined)
                }
              >
                {#each [...TASK_PRIORITIES].reverse() as priority (priority)}
                  <RadioItem value={priority}>
                    <PriorityIndicator {priority} />
                  </RadioItem>
                {/each}
                <RadioItem value="none">{m.task_priority_none()}</RadioItem>
              </RadioGroup>
            </SubContent>
          </Sub>
        {/if}
      {/if}
    {/snippet}
    {#snippet afterArchive()}
      {#if !read_only}
        <Separator />
        <Sub>
          <SubTrigger><EllipsisIcon />{m.task_more_actions()}</SubTrigger>
          <SubContent class="min-w-48">
            {#if onSelect}
              <Item
                title={m.task_selection_hint()}
                onclick={() => onSelect(null)}
              >
                <SquareCheckIcon />
                {selected ? m.task_deselect() : m.task_select()}
              </Item>
            {/if}
            {#if onAddToPlan}
              <Item onclick={onAddToPlan}><SunIcon />{m.daily_plan_add()}</Item>
            {/if}
            {#if onAddToFlow && flow_tabs?.length === 1}
              {@const tab = flow_tabs[0]}
              <Item onclick={() => onAddToFlow(tab)}>
                <WorkflowIcon />
                {m.task_add_to_flow()}
              </Item>
            {:else if onAddToFlow && flow_tabs && flow_tabs.length > 1}
              <Sub>
                <SubTrigger>
                  <WorkflowIcon />
                  {m.task_add_to_flow()}
                </SubTrigger>
                <SubContent class="max-w-64">
                  {#each flow_tabs as tab (tab.id)}
                    <Item onclick={() => onAddToFlow(tab)}>
                      <span class="truncate">{tab_label(tab)}</span>
                    </Item>
                  {/each}
                </SubContent>
              </Sub>
            {/if}
            {#if onFloatTask || has_widget}
              <Separator />
              {#if onFloatTask}
                <Item onclick={onFloatTask}>
                  <PictureInPicture2Icon />{m.task_float_on_desktop()}
                </Item>
              {/if}
              {#if has_widget}
                <Item
                  onclick={() => {
                    prevent_menu_focus_restore = true;
                    onDesktopTask?.();
                  }}
                >
                  <PanelsTopLeftIcon />{m.desktop_widget_add()}
                </Item>
              {/if}
            {/if}
            <Separator />
            <Item onclick={onDuplicateTask}>
              <CopyIcon />{m.task_duplicate_action()}
            </Item>
            <Item
              onclick={() => {
                move_dialog_open = true;
              }}
            >
              <MoveRightIcon />{m.task_move_board()}
            </Item>
            {#if onSaveAsTemplate}
              <Item onclick={onSaveAsTemplate}>
                <LayoutTemplateIcon />{m.task_template_save()}
              </Item>
            {/if}
            <Item onclick={onExportTask}><Share2Icon />{m.task_share()}</Item>
          </SubContent>
        </Sub>
      {/if}
    {/snippet}
  </TaskActionItems>
{/snippet}

{#if move_dialog_open}
  <MoveTaskDialog bind:open={move_dialog_open} {task} />
{/if}
