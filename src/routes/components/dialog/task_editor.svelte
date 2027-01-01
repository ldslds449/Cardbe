<script lang="ts" module>
  // Kept across openings; plain text shows the preview beside the editor.
  const editor_layout = $state({ split_preview: true });
</script>

<script lang="ts">
  import { m } from "#lib/paraglide/messages.js";
  import "#lib/i18n/locale.svelte.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.js";
  import * as Popover from "#lib/components/ui/popover/index.js";
  import * as ColorPicker from "#lib/components/ui/color-picker/index.js";
  import * as Command from "#lib/components/ui/command/index.js";
  import { TagInput } from "#lib/components/ui/tag-input/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { ScrollArea } from "#lib/components/ui/scroll-area/index.js";
  import {
    RichTextEditor,
    type RichTextEditorHandle,
  } from "#lib/components/editor/index.js";
  import * as Select from "#lib/components/ui/select/index.js";
  import { DragDropProvider } from "@dnd-kit-svelte/svelte";

  import PaletteIcon from "@lucide/svelte/icons/palette";
  import ResetIcon from "@lucide/svelte/icons/rotate-ccw";
  import Maximize2Icon from "@lucide/svelte/icons/maximize-2";
  import Minimize2Icon from "@lucide/svelte/icons/minimize-2";
  import CircleHelpIcon from "@lucide/svelte/icons/circle-help";
  import CheckIcon from "@lucide/svelte/icons/check";
  import XIcon from "@lucide/svelte/icons/x";
  import LayoutTemplateIcon from "@lucide/svelte/icons/layout-template";
  import CardReferencePicker from "#lib/components/editor/card-reference-picker.svelte";
  import { editorMode } from "#lib/components/editor/mode.js";
  import { waitFor } from "#lib/components/editor/wait-for.js";
  import { SplitScrollSync } from "#lib/components/editor/split-scroll-sync.js";

  import { tick, untrack, type Snippet } from "svelte";
  import { Checkbox } from "#lib/components/ui/checkbox/index.js";

  import PlusIcon from "@lucide/svelte/icons/plus";
  import TrashIcon from "@lucide/svelte/icons/trash-2";

  import {
    type Task,
    type TaskTemplate,
    type RecurrenceFrequency,
    clone_task,
    create_task,
    create_task_item,
    is_task_priority,
    priority_label,
    reset_task,
    TASK_PRIORITIES,
  } from "../../type/task.svelte";
  import {
    display_task_color,
    is_preset_color,
    preset_display_color,
    task_color_presets,
  } from "../../utils/task-color";
  import DateTimePicker from "../date_time_picker.svelte";
  import { is_valid_date_range } from "../../utils/task-date-range";
  import SortableChecklistItem from "../task/sortable_checklist_item.svelte";
  import TaskBlockersField from "../task/task_blockers_field.svelte";
  import type { Column } from "../../type/column.svelte";
  import Markdown from "../markdown.svelte";
  import MarkdownOutlineMenu from "../markdown_outline_menu.svelte";
  import {
    reminderLabel,
    reminderMinutes,
  } from "../workspace/notification-reminders";
  import {
    markdown_outline,
    markdown_stats,
    split_markdown_sections,
  } from "../../utils/markdown-outline";
  import { take_description_reveal } from "./description-reveal";
  import {
    layout_widths,
    task_dialog_is_split,
  } from "../../layout-widths.svelte";

  type CardReferenceOption = {
    task: Task;
    column_name: string;
  };

  let {
    task = $bindable(create_task()),
    dialog_ref,
    expanded: description_expanded = $bindable(false),
    header_actions,
    reminder = $bindable(),
    saved_reminder,
    general_reminder = 0,
    notify_enabled = true,
    label_suggestions = [],
    card_reference_options = [],
    columns = [],
    dialog_title,
    submit_button_text,
    auto_focus_title = false,
    show_template_name = false,
    template_name = $bindable(""),
    show_template_picker = false,
    templates = [],
    selected_template_id = $bindable("none"),
    on_template_change = () => {},
    dialog_done_callback = async () => {},
    submitting = $bindable(false),
  }: {
    task: Task;
    /** The dialog element, focused when no field takes focus. */
    dialog_ref: HTMLDivElement | null;
    /** Shows only the description editor, filling the dialog. */
    expanded?: boolean;
    header_actions?: Snippet;
    /** The reminder chosen in this draft; `null` uses the general setting. */
    reminder?: number | null;
    /** The saved reminder; `undefined` while it is loading. */
    saved_reminder?: number | null;
    /** Minutes of the general reminder setting. */
    general_reminder?: number;
    notify_enabled?: boolean;
    label_suggestions?: string[];
    card_reference_options?: CardReferenceOption[];
    /** The board's columns, for choosing the tasks this one waits on. */
    columns?: Column[];
    dialog_title: string;
    submit_button_text: string;
    auto_focus_title?: boolean;
    show_template_name?: boolean;
    template_name?: string;
    show_template_picker?: boolean;
    templates?: TaskTemplate[];
    selected_template_id?: string;
    on_template_change?: (template_id: string) => void;
    dialog_done_callback?: () => Promise<void> | void;
    submitting?: boolean;
  } = $props();

  const shown_reminder = $derived(
    reminder === undefined ? saved_reminder : reminder,
  );
  function reminder_label(minutes: number | null) {
    return minutes === null
      ? m.task_reminder_general({ reminder: reminderLabel(general_reminder) })
      : reminderLabel(minutes);
  }
  function set_reminder(value: string) {
    const minutes = value === "general" ? null : Number(value);
    // Returning to the saved choice leaves nothing to save.
    reminder = minutes === saved_reminder ? undefined : minutes;
  }

  let invalid_title = $state(false);
  // A date-only due date covers its whole day, so a start on that day is valid.
  let invalid_time_range = $derived(!is_valid_date_range(task));
  let invalid_template_name = $state(false);
  let show_saving = $state(false);
  let previewing_description = $state(false);
  let viewport_width = $state(globalThis.innerWidth ?? Infinity);
  const split_layout = $derived(
    task_dialog_is_split(layout_widths.task_dialog_width, viewport_width),
  );
  let template_picker_open = $state(false);
  // Applying or removing a template replaces the card, so confirm once the
  // user has changed it since it was opened or last replaced, or when it
  // opened with content of its own, such as an imported card.
  let template_baseline = "";
  let template_baseline_replaceable = false;
  let pending_template_id = $state<string | null>(null);
  let card_reference_picker_open = $state(false);
  let title_ref = $state<HTMLInputElement | null>(null);
  let label_input_ref = $state<TagInput | null>(null);
  let description_ref = $state<RichTextEditorHandle | null>(null);
  let expanded_description_ref = $state<RichTextEditorHandle | null>(null);
  // Both description editors show the same text, so a `[[` picker closed in
  // one stays closed in the other.
  const description_reference_dismissals = new Set<number>();
  let reference_trigger_start = $state<number | undefined>(undefined);
  let split_editor_pane = $state<HTMLDivElement | null>(null);
  let split_preview_viewport = $state<HTMLDivElement | null>(null);
  let split_preview_height = $state(0);
  // Width changes rewrap both panes even when the preview height stays.
  let split_preview_width = $state(0);
  const split_scroll = new SplitScrollSync(
    () => split_editor_pane,
    () => split_preview_viewport,
    () => description_outline.map((heading) => heading.start),
  );
  // Text edits, rendering, and resizing all move headings. Realign once the
  // preview shows the edit; aligning to the stale preview makes it jitter.
  $effect(() => {
    void task.description;
    split_scroll.invalidate();
  });
  $effect(() => {
    void live_preview;
    void split_preview_height;
    void split_preview_width;
    void split_preview_viewport;
    split_scroll.invalidate();
    void tick().then(() => split_scroll.sync());
  });
  const description_stats = $derived(markdown_stats(task.description));
  const description_outline = $derived(markdown_outline(task.description));
  // Rendering long Markdown on every keystroke would slow typing down.
  let live_preview = $state(current_description());
  $effect(() => {
    const description = task.description;
    if (!description_expanded) {
      return;
    }
    const timeout = window.setTimeout(() => (live_preview = description), 150);
    return () => window.clearTimeout(timeout);
  });
  // The inline editor stays mounted under the expanded one. Following every
  // keystroke there would re-parse the whole description, so it keeps the
  // text it had and catches up once the expanded editor closes.
  let held_description = "";
  const inline_description = $derived.by(() => {
    if (!description_expanded) {
      held_description = task.description;
    }
    return held_description;
  });

  // Unchanged sections keep their rendered output while another is edited.
  // A single title above the sections should not keep them together.
  const live_preview_sections = $derived.by(() => {
    const outline = markdown_outline(live_preview);
    const seen = new Set<number>();
    let level = Infinity;
    for (const heading of outline) {
      if (seen.has(heading.level)) {
        level = Math.min(level, heading.level);
      }
      seen.add(heading.level);
    }
    return split_markdown_sections(
      live_preview,
      outline.filter((heading) => heading.level >= level),
    ).map((section) => live_preview.slice(section.start, section.end));
  });

  function current_description() {
    return task.description;
  }

  // The inline and expanded editors share the editor mode and therefore the
  // same position space, so the caret carries between them.
  let selection_generation = 0;
  async function move_selection(
    from: RichTextEditorHandle | null,
    to: () => RichTextEditorHandle | null,
  ) {
    const generation = ++selection_generation;
    const selection = from?.getSelection();
    const editor = await waitFor(to);
    // A later expand or collapse owns the caret now.
    if (generation !== selection_generation) {
      return;
    }
    if (selection && editor?.setSelection) {
      editor.setSelection(selection);
    } else {
      editor?.focus();
    }
  }

  function expand_description() {
    live_preview = task.description;
    description_expanded = true;
    void move_selection(description_ref, () => expanded_description_ref);
  }

  export function collapse_description() {
    description_expanded = false;
    void move_selection(expanded_description_ref, () => description_ref);
  }

  export function commit_pending() {
    label_input_ref?.commitPendingTag();
  }

  export async function focus_initial() {
    const reveal = take_description_reveal(task.id);
    await tick();
    const editor = description_expanded
      ? expanded_description_ref
      : description_ref;
    if (reveal) {
      editor?.reveal?.(reveal);
    } else if (description_expanded) {
      editor?.focus();
    } else if (auto_focus_title) {
      title_ref?.focus();
    } else {
      dialog_ref?.focus();
    }
  }

  const selected_template = $derived(
    templates.find(
      (template) => template.id.toString() === selected_template_id,
    ),
  );

  function task_snapshot() {
    return JSON.stringify($state.snapshot(task));
  }

  // A blank new card keeps only the due time it was opened with.
  function is_blank_task() {
    const blank = clone_task($state.snapshot(task));
    reset_task(blank);
    blank.id = task.id;
    blank.due_time = $state.snapshot(task.due_time);
    return JSON.stringify(blank) === task_snapshot();
  }

  // The parent may hand over another card, or reset this one, while the
  // picker stays shown.
  $effect(() => {
    void task;
    void task.id;
    if (show_template_picker) {
      untrack(() => {
        template_baseline = task_snapshot();
        template_baseline_replaceable = is_blank_task();
      });
    }
  });

  function request_template(template_id: string) {
    template_picker_open = false;
    if (template_id === selected_template_id) {
      return;
    }
    if (
      template_baseline_replaceable &&
      task_snapshot() === template_baseline
    ) {
      void apply_template(template_id);
    } else {
      pending_template_id = template_id;
    }
  }

  async function apply_template(template_id: string) {
    pending_template_id = null;
    selected_template_id = template_id;
    on_template_change(template_id);
    await tick();
    template_baseline = task_snapshot();
    template_baseline_replaceable = true;
  }

  function handle_description_change() {
    const editor_ref = description_expanded
      ? expanded_description_ref
      : description_ref;
    const selection = editor_ref?.getSelection();
    if (!selection) {
      return;
    }
    // The rich editor opens its own picker at the cursor.
    if (
      $editorMode === "plain" &&
      editor_ref?.getTextBeforeCursor(2) === "[[" &&
      !editor_ref.isReferenceDismissed?.(selection.from - 2)
    ) {
      reference_trigger_start = selection.from - 2;
      card_reference_picker_open = true;
    }
  }

  function set_recurrence(value: string) {
    if (value === "none") {
      task.recurrence = undefined;
      return;
    }
    task.recurrence = {
      frequency: value as RecurrenceFrequency,
      interval: Math.max(1, task.recurrence?.interval ?? 1),
    };
  }

  async function focus_item(item_id: string, prevent_scroll = false) {
    await tick();
    document
      .querySelector<HTMLInputElement>(`[data-task-item-input="${item_id}"]`)
      ?.focus({ preventScroll: prevent_scroll });
  }

  async function add_item(after_index?: number) {
    const item = create_task_item();
    const insertion_index =
      after_index === undefined ? task.items.length : after_index + 1;
    task.items.splice(insertion_index, 0, item);
    task.items = [...task.items];
    await focus_item(item.id);
  }

  function remove_item(item_id: string) {
    task.items = task.items.filter((item) => item.id !== item_id);
  }

  async function delete_item(item_id: string) {
    const item_index = task.items.findIndex((item) => item.id === item_id);
    if (item_index === -1) {
      return;
    }
    const focus_target =
      task.items[item_index + 1] ?? task.items[item_index - 1];
    remove_item(item_id);
    if (focus_target) {
      await focus_item(focus_target.id, true);
    } else {
      await tick();
      document
        .querySelector<HTMLButtonElement>("[data-add-task-item]")
        ?.focus({ preventScroll: true });
    }
  }

  async function remove_blank_item(item_id: string, focus_index?: number) {
    const item = task.items.find((candidate) => candidate.id === item_id);
    if (!item || item.text.trim().length > 0) {
      return;
    }
    remove_item(item_id);
    const target =
      task.items[
        Math.min(focus_index ?? task.items.length - 1, task.items.length - 1)
      ];
    if (target) {
      await focus_item(target.id);
    }
  }

  function handle_item_drag_over(event: any) {
    const source = event.operation?.source;
    const target = event.operation?.target;
    if (
      source?.type !== "checklist-item" ||
      target?.type !== "checklist-item"
    ) {
      return;
    }

    const source_id = source.id?.toString();
    const target_id = target.id?.toString();
    if (!source_id || !target_id || source_id === target_id) {
      return;
    }

    const source_index = task.items.findIndex((item) => item.id === source_id);
    const target_index = task.items.findIndex((item) => item.id === target_id);
    if (source_index === -1 || target_index === -1) {
      return;
    }

    const reordered_items = [...task.items];
    const [moved_item] = reordered_items.splice(source_index, 1);
    reordered_items.splice(target_index, 0, moved_item);
    task.items = reordered_items;
  }

  $effect(() => {
    if (!task.due_time && task.recurrence) {
      task.recurrence = undefined;
    }
  });

  const submit_disabled = $derived(
    task.title.length == 0 ||
      (show_template_name && !template_name.trim()) ||
      submitting,
  );

  export function handle_submit_shortcut(event: KeyboardEvent) {
    if (
      event.key !== "Enter" ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      event.isComposing
    ) {
      return;
    }
    event.preventDefault();
    if (!submit_disabled) {
      void try_submit();
    }
  }

  async function try_submit() {
    label_input_ref?.commitPendingTag();
    if (show_template_name && template_name.trim().length === 0) {
      invalid_template_name = true;
      return;
    }
    if (task.title.length === 0) {
      invalid_title = true;
      return;
    }
    if (invalid_time_range) {
      return;
    }
    submitting = true;
    const saving_indicator_timeout = window.setTimeout(() => {
      show_saving = true;
    }, 300);
    try {
      await dialog_done_callback();
    } finally {
      window.clearTimeout(saving_indicator_timeout);
      show_saving = false;
      submitting = false;
    }
  }
</script>

{#snippet card_reference_picker()}
  <CardReferencePicker
    editor={description_expanded ? expanded_description_ref : description_ref}
    options={card_reference_options}
    excludeTaskId={task.id}
    bind:open={card_reference_picker_open}
    bind:triggerStart={reference_trigger_start}
  />
{/snippet}

<svelte:window bind:innerWidth={viewport_width} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class={[
    "flex max-h-[85vh] min-h-0 flex-col overflow-hidden",
    (split_layout || description_expanded) && "h-[min(85vh,56rem)]",
  ]}
  onkeydown={handle_submit_shortcut}
>
  <Dialog.Header>
    <div class="flex items-center gap-3 pe-8">
      <Dialog.Title class="min-w-0 flex-1">{dialog_title}</Dialog.Title>
      {@render template_picker()}
      {@render header_actions?.()}
    </div>
    <Dialog.Description class="sr-only">
      {description_expanded ? m.editor_expanded_description() : ""}
    </Dialog.Description>
  </Dialog.Header>
  <form
    class="flex min-h-0 flex-1 flex-col"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
    }}
  >
    {#if description_expanded}
      {@render expanded_description()}
    {/if}
    <div class={description_expanded ? "hidden" : "contents"}>
      {#if split_layout}
        <div class="flex min-h-0 flex-1 gap-6">
          <ScrollArea
            orientation="vertical"
            class="min-h-0 w-80 shrink-0 border-e"
          >
            <div class="py-4 ps-1 pe-6">
              <Field.Group>
                {@render property_fields()}
              </Field.Group>
            </div>
          </ScrollArea>
          <Field.Group class="min-h-0 min-w-0 flex-1 px-1 py-4">
            {@render title_fields()}
            {@render description_field(true)}
          </Field.Group>
        </div>
      {:else}
        <ScrollArea orientation="vertical" class="min-h-0 flex-1 rounded-md">
          <div class="w-full py-4 ps-1 pe-4">
            <Field.Set>
              <Field.Group>
                {@render title_fields()}
                {@render property_fields()}
                {@render description_field(false)}
              </Field.Group>
            </Field.Set>
          </div>
        </ScrollArea>
      {/if}
    </div>
    <Dialog.Footer
      class="mt-auto shrink-0 justify-center border-t bg-background/95 px-1 py-3 shadow-[0_-8px_16px_-16px_rgb(0_0_0_/_0.45)] backdrop-blur-sm sm:justify-center"
    >
      <Button
        class="min-w-40"
        disabled={submit_disabled}
        type="button"
        onclick={() => void try_submit()}
      >
        {show_saving ? m.common_saving() : submit_button_text}
      </Button>
    </Dialog.Footer>
  </form>
</div>

{#snippet expanded_description()}
  <div class="flex min-h-0 flex-1 flex-col gap-2 px-1 py-4">
    <div class="flex items-center justify-between gap-2">
      <p class="text-sm font-medium">{m.task_description()}</p>
      <div class="flex items-center gap-1">
        {#if description_outline.length > 0}
          <MarkdownOutlineMenu
            outline={description_outline}
            onselect={(heading) => {
              expanded_description_ref?.reveal?.({
                offset: heading.start,
                text: heading.text,
              });
              return true;
            }}
          />
        {/if}
        {#if !previewing_description}
          {@render card_reference_picker()}
        {/if}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-7 gap-1.5 px-2 text-xs"
          aria-label={m.task_collapse_description()}
          title={m.task_collapse_description()}
          onclick={collapse_description}
        >
          <Minimize2Icon class="size-3.5" />
          <span class="hidden sm:inline">{m.editor_collapse()}</span>
        </Button>
      </div>
    </div>
    <div class="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:gap-4">
      <!-- These handlers only track which pane drives scroll sync. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        bind:this={split_editor_pane}
        class="flex min-h-0 min-w-0 flex-1 flex-col"
        onpointerenter={() => split_scroll.drive("editor")}
        onfocusin={() => split_scroll.drive("editor")}
        onkeydown={() => split_scroll.drive("editor")}
        onscrollcapture={(event) => split_scroll.scrolled("editor", event)}
      >
        <RichTextEditor
          bind:ref={expanded_description_ref}
          bind:splitPreview={editor_layout.split_preview}
          containerClass="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border bg-background"
          class="min-h-0 flex-1 px-3 py-4 sm:px-6"
          placeholder={m.task_description_placeholder()}
          showToolbar
          cardReferenceOptions={card_reference_options}
          cardReferenceExcludeId={task.id}
          value={task.description}
          referenceDismissals={description_reference_dismissals}
          onvaluechange={(content) => {
            task.description = content;
            handle_description_change();
          }}
        />
      </div>
      {#if $editorMode === "plain" && editor_layout.split_preview}
        <section
          class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border bg-background"
          aria-label={m.editor_live_preview()}
          onpointerenter={() => split_scroll.drive("preview")}
          onfocusin={() => split_scroll.drive("preview")}
          onscrollcapture={(event) => split_scroll.scrolled("preview", event)}
        >
          <p
            class="flex h-10 shrink-0 items-center border-b px-3 text-xs font-medium text-muted-foreground"
          >
            {m.editor_live_preview()}
          </p>
          <ScrollArea
            type="auto"
            class="min-h-0 flex-1"
            bind:viewport={split_preview_viewport}
          >
            <div
              class="px-3 py-4 sm:px-6"
              bind:clientHeight={split_preview_height}
              bind:clientWidth={split_preview_width}
            >
              {#if live_preview.trim()}
                {#each live_preview_sections as section, index (index)}
                  <Markdown md={section} />
                {/each}
              {:else}
                <p class="text-sm text-muted-foreground">
                  {m.editor_preview_empty()}
                </p>
              {/if}
            </div>
          </ScrollArea>
        </section>
      {/if}
    </div>
    <p class="text-end text-xs text-muted-foreground">
      {m.editor_stats(description_stats)}
    </p>
  </div>
{/snippet}

{#snippet template_picker()}
  {#if show_template_picker && templates.length > 0}
    <Popover.Root bind:open={template_picker_open}>
      <Popover.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            type="button"
            variant="outline"
            size="sm"
            class="max-w-56 shrink-0"
          >
            <LayoutTemplateIcon />
            <span class="truncate">
              {selected_template
                ? selected_template.name
                : m.task_template_apply()}
            </span>
          </Button>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content class="w-80 p-0" align="end">
        <Command.Root>
          <Command.Input
            placeholder={m.task_template_search_placeholder()}
            aria-label={m.task_template_search()}
          />
          <Command.List class="max-h-80" aria-label={m.task_template_choose()}>
            <Command.Empty>{m.task_template_empty()}</Command.Empty>
            <Command.Group value="templates">
              {#each templates as template (template.id)}
                <Command.Item
                  value={template.id.toString()}
                  keywords={[
                    template.name,
                    template.task.title,
                    ...template.task.labels,
                  ]}
                  onSelect={() => request_template(template.id.toString())}
                >
                  <CheckIcon
                    class={
                      selected_template_id === template.id.toString()
                        ? ""
                        : "text-transparent"
                    }
                  />
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-sm font-medium">
                      {template.name}
                    </div>
                    <div class="truncate text-xs text-muted-foreground">
                      {template.task.title || m.task_template_untitled()}
                      ·
                      {m.task_checklist_count({
                        count: template.task.items.length,
                      })}
                    </div>
                  </div>
                </Command.Item>
              {/each}
            </Command.Group>
            {#if selected_template}
              <Command.Separator />
              <Command.Group value="actions">
                <Command.Item
                  value="remove-template"
                  onSelect={() => request_template("none")}
                >
                  <XIcon />
                  {m.task_template_remove()}
                </Command.Item>
              </Command.Group>
            {/if}
          </Command.List>
        </Command.Root>
      </Popover.Content>
    </Popover.Root>
    <AlertDialog.Root
      open={pending_template_id !== null}
      onOpenChange={(value) => {
        if (!value) {
          pending_template_id = null;
        }
      }}
    >
      <AlertDialog.Content>
        <AlertDialog.Header>
          <AlertDialog.Title>
            {m.task_template_replace_title()}
          </AlertDialog.Title>
          <AlertDialog.Description>
            {pending_template_id === "none"
              ? m.task_template_remove_description()
              : m.task_template_replace_description()}
          </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer>
          <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
          <AlertDialog.Action
            onclick={() => {
              if (pending_template_id !== null) {
                void apply_template(pending_template_id);
              }
            }}
          >
            {pending_template_id === "none"
              ? m.task_template_remove()
              : m.task_template_replace_confirm()}
          </AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog.Root>
  {/if}
{/snippet}

{#snippet title_fields()}
  {#if show_template_name}
    <Field.Field data-invalid={invalid_template_name}>
      <Field.FieldLabel for="template-edit-name">
        {m.task_template_name()}
      </Field.FieldLabel>
      <Input
        id="template-edit-name"
        placeholder={m.task_template_name()}
        bind:value={template_name}
        required
        onfocusout={() => {
          invalid_template_name = template_name.trim().length === 0;
        }}
        onfocusin={() => {
          invalid_template_name = false;
        }}
      />
      {#if invalid_template_name}
        <Field.Error>{m.task_template_name_required()}</Field.Error>
      {:else}
        <Field.Description>{m.template_reset_fields()}</Field.Description>
      {/if}
    </Field.Field>
  {/if}
  <Field.Field data-invalid={invalid_title}>
    <Field.FieldLabel for="title">{m.task_title()}</Field.FieldLabel>
    <Input
      id="title"
      bind:ref={title_ref}
      placeholder={m.task_title()}
      class="col-span-5"
      bind:value={task.title}
      required
      onfocusout={() => {
        invalid_title = task.title.length == 0;
      }}
      onfocusin={() => {
        invalid_title = false;
      }}
    />
    {#if invalid_title}
      <Field.Error>{m.task_title_required()}</Field.Error>
    {/if}
  </Field.Field>
{/snippet}

{#snippet property_fields()}
  <Field.Field>
    <Popover.Root>
      <Popover.Trigger>
        {#snippet child({ props })}
          <div class="flex items-center gap-4">
            <div
              class="size-8 rounded-full border-2"
              style="background-color: {task.color.length == 0
                ? 'var(--foreground)'
                : display_task_color(task.color)};"
            ></div>
            <Button {...props} variant="outline" class="flex-1">
              <PaletteIcon></PaletteIcon>
              {task.color.length == 0
                ? m.ui_default()
                : display_task_color(task.color)}
            </Button>
            <Button
              variant="outline"
              aria-label={m.task_color_reset()}
              title={m.task_color_reset()}
              onclick={() => {
                task.color = "";
              }}
            >
              <ResetIcon></ResetIcon>
            </Button>
          </div>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content class="w-auto p-0">
        <div class="border-b p-3">
          <p class="mb-2 text-xs font-medium text-muted-foreground">
            {m.task_quick_colors()}
          </p>
          <div class="grid grid-cols-9 gap-2">
            {#each task_color_presets as preset}
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                class="size-7 rounded-full border-2 border-background shadow-sm ring-offset-2 ring-offset-background aria-pressed:ring-2 aria-pressed:ring-ring"
                style={`background-color: ${preset_display_color(preset)}`}
                aria-label={m.task_color_use({
                  name: {
                    Slate: m.color_slate,
                    Red: m.color_red,
                    Orange: m.color_orange,
                    Amber: m.color_amber,
                    Green: m.color_green,
                    Cyan: m.color_cyan,
                    Blue: m.color_blue,
                    Violet: m.color_violet,
                    Pink: m.color_pink,
                  }[preset.name](),
                  color: preset_display_color(preset),
                })}
                aria-pressed={is_preset_color(task.color, preset)}
                title={preset.name}
                onclick={() => {
                  task.color = preset.light;
                }}
              ></Button>
            {/each}
          </div>
        </div>
        <div class="p-3">
          <ColorPicker.Root bind:value={task.color} />
        </div>
      </Popover.Content>
    </Popover.Root>
  </Field.Field>
  <!-- Templates keep no dates, so they offer no dates or repeats to set. -->
  {#if !show_template_name}
    <div class="grid gap-4 @sm/field-group:grid-cols-2">
      <Field.Field data-invalid={invalid_time_range}>
        <Field.FieldLabel id="task-start-label">
          {m.task_start_time()}
        </Field.FieldLabel>
        <DateTimePicker
          bind:value={task.start_time}
          bind:at_midnight={task.start_at_midnight}
          labelledby="task-start-label"
          emptyLabel={m.task_start_none()}
          clearLabel={m.task_start_clear()}
          invalid={invalid_time_range}
        />
      </Field.Field>
      <Field.Field data-invalid={invalid_time_range}>
        <Field.FieldLabel id="task-due-label">
          {m.task_due_time()}
        </Field.FieldLabel>
        <DateTimePicker
          bind:value={task.due_time}
          bind:at_midnight={task.due_at_midnight}
          labelledby="task-due-label"
          invalid={invalid_time_range}
        />
      </Field.Field>
    </div>
    {#if invalid_time_range}
      <Field.Error>{m.task_start_after_due()}</Field.Error>
    {/if}
    {#if task.due_time}
      <Field.Field>
        <Field.FieldLabel id="task-reminder-label">
          {m.task_reminder()}
        </Field.FieldLabel>
        <Select.Root
          type="single"
          disabled={shown_reminder === undefined}
          value={String(shown_reminder ?? "general")}
          onValueChange={set_reminder}
        >
          <Select.Trigger
            class="w-full"
            aria-labelledby="task-reminder-label task-reminder-value"
            aria-describedby="task-reminder-help"
          >
            <span id="task-reminder-value">
              {reminder_label(shown_reminder ?? null)}
            </span>
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="general">{reminder_label(null)}</Select.Item>
            {#each reminderMinutes as minutes (minutes)}
              <Select.Item value={String(minutes)}>
                {reminder_label(minutes)}
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
        <Field.Description id="task-reminder-help">
          {notify_enabled
            ? m.task_reminder_device_only()
            : m.task_reminder_notifications_off()}
        </Field.Description>
      </Field.Field>
      <Field.Field>
        <Field.FieldLabel>{m.task_repeat()}</Field.FieldLabel>
        <div class="flex items-center gap-2">
          {#if task.recurrence}
            <span class="text-sm text-muted-foreground">
              {m.task_repeat_every()}
            </span>
            <Input
              class="w-20"
              type="number"
              min="1"
              max="999"
              aria-label={m.task_repeat_interval()}
              bind:value={task.recurrence.interval}
              onfocusout={() => {
                if (task.recurrence) {
                  task.recurrence.interval = Math.min(
                    999,
                    Math.max(1, Number(task.recurrence.interval) || 1),
                  );
                }
              }}
            />
          {/if}
          <Select.Root
            type="single"
            value={task.recurrence?.frequency ?? "none"}
            onValueChange={(value) => set_recurrence(value ?? "none")}
          >
            <Select.Trigger class="min-w-40 flex-1">
              {task.recurrence?.frequency === "daily"
                ? m.task_repeat_days_label()
                : task.recurrence?.frequency === "weekly"
                  ? m.task_repeat_weeks_label()
                  : task.recurrence?.frequency === "monthly"
                    ? m.task_repeat_months_label()
                    : m.task_repeat_none()}
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="none">{m.task_repeat_none()}</Select.Item>
              <Select.Item value="daily">{m.task_repeat_days()}</Select.Item>
              <Select.Item value="weekly">{m.task_repeat_weeks()}</Select.Item>
              <Select.Item value="monthly">
                {m.task_repeat_months()}
              </Select.Item>
            </Select.Content>
          </Select.Root>
        </div>
        {#if task.recurrence}
          <Field.Description>
            {m.task_repeat_description()}
          </Field.Description>
        {/if}
      </Field.Field>
    {/if}
  {/if}
  <Field.Field>
    <Field.FieldLabel id="task-priority-label">
      {m.task_priority()}
    </Field.FieldLabel>
    <Select.Root
      type="single"
      value={task.priority ?? "none"}
      onValueChange={(value) => {
        task.priority = is_task_priority(value) ? value : undefined;
      }}
    >
      <Select.Trigger class="w-full" aria-labelledby="task-priority-label">
        {priority_label(task.priority)}
      </Select.Trigger>
      <Select.Content>
        <Select.Item value="none">{m.task_priority_none()}</Select.Item>
        {#each [...TASK_PRIORITIES].reverse() as priority (priority)}
          <Select.Item value={priority}>{priority_label(priority)}</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </Field.Field>
  {#if columns.length > 0 && !show_template_name}
    <TaskBlockersField
      task_id={task.id}
      bind:blocked_by={task.blocked_by}
      {columns}
    />
  {/if}
  <Field.Field>
    <div class="flex items-center gap-1.5">
      <Field.FieldLabel for="label">{m.task_label()}</Field.FieldLabel>
      <div class="group/label-help relative inline-flex">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground"
          aria-label={m.task_label_help()}
          aria-describedby="label-format-help"
        >
          <CircleHelpIcon class="size-3.5" />
        </Button>
        <div
          id="label-format-help"
          role="tooltip"
          class="pointer-events-none absolute bottom-full left-0 z-50 mb-2 w-max max-w-64 rounded-md bg-popover px-3 py-2 text-xs leading-relaxed text-popover-foreground opacity-0 shadow-md ring-1 ring-foreground/10 transition-opacity group-hover/label-help:opacity-100 group-focus-within/label-help:opacity-100"
        >
          {m.task_label_owner_help({
            example: "owner:Name",
          })}<br />
          {m.task_label_type_help({
            example: "type:Category",
          })}<br />
          {m.task_label_status_help({
            example: "status:State",
          })}<br />
          {m.task_label_effort_help({ example: "effort:Size" })}
        </div>
      </div>
    </div>
    <TagInput
      bind:this={label_input_ref}
      bind:tags={task.labels}
      suggestions={label_suggestions}
      placeholder={m.task_label_add()}
    />
  </Field.Field>
  <Field.Field>
    <Field.FieldLabel>{m.task_checklist()}</Field.FieldLabel>
    <div class="space-y-2">
      <DragDropProvider onDragOver={handle_item_drag_over}>
        <div role="list" class="space-y-2">
          {#each task.items as item, item_index (item.id)}
            <SortableChecklistItem item_id={item.id} index={item_index}>
              {#if !show_template_name}
                <Checkbox
                  bind:checked={item.completed}
                  aria-label={
                    item.completed
                      ? m.task_item_mark_incomplete({
                          name: item.text || m.task_item(),
                        })
                      : m.task_item_mark_complete({
                          name: item.text || m.task_item(),
                        })
                  }
                />
              {/if}
              <Input
                class={`h-7 min-w-0 flex-1 border-0 px-1.5 py-1 text-sm shadow-none focus-visible:ring-0 ${item.completed ? "text-muted-foreground line-through" : ""}`}
                placeholder={m.task_item()}
                data-task-item-input={item.id}
                bind:value={item.text}
                onfocusout={() => void remove_blank_item(item.id)}
                onkeydown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void add_item(item_index);
                  } else if (
                    event.key === "Escape" &&
                    item.text.trim().length === 0
                  ) {
                    event.preventDefault();
                    void remove_blank_item(item.id, item_index - 1);
                  }
                }}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                class="size-7 text-muted-foreground hover:text-destructive"
                aria-label={m.task_item_delete()}
                title={m.task_item_delete()}
                onpointerdown={(event) => event.preventDefault()}
                onclick={() => void delete_item(item.id)}
              >
                <TrashIcon />
              </Button>
            </SortableChecklistItem>
          {/each}
        </div>
      </DragDropProvider>
      <Button
        data-add-task-item
        variant="outline"
        size="sm"
        class="h-8 w-full"
        onclick={() => void add_item()}
      >
        <PlusIcon />
        {m.task_item_add()}
      </Button>
    </div>
  </Field.Field>
{/snippet}

{#snippet description_field(wide: boolean)}
  <Field.Field class={wide ? "min-h-40 flex-1" : undefined}>
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5">
        <Field.FieldLabel for="description">
          {m.task_description()}
        </Field.FieldLabel>
        <div class="group/reference-help relative inline-flex">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="text-muted-foreground"
            aria-label={m.task_reference_help()}
            aria-describedby="card-reference-help"
          >
            <CircleHelpIcon class="size-3.5" />
          </Button>
          <div
            id="card-reference-help"
            role="tooltip"
            class="pointer-events-none absolute bottom-full left-0 z-50 mb-2 w-max max-w-64 rounded-md bg-popover px-3 py-2 text-xs leading-relaxed text-popover-foreground opacity-0 shadow-md ring-1 ring-foreground/10 transition-opacity group-hover/reference-help:opacity-100 group-focus-within/reference-help:opacity-100"
          >
            {m.task_reference_hint()}
          </div>
        </div>
      </div>
      <div class="flex items-center gap-1">
        {#if
          !description_expanded &&
          !previewing_description &&
          description_outline.length > 0
        }
          <MarkdownOutlineMenu
            outline={description_outline}
            onselect={(heading) => {
              description_ref?.reveal?.({
                offset: heading.start,
                text: heading.text,
              });
              return true;
            }}
          />
        {/if}
        {#if !description_expanded && !previewing_description}
          {@render card_reference_picker()}
        {/if}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-7 gap-1.5 px-2 text-xs"
          aria-label={m.task_expand_description()}
          title={m.task_expand_description()}
          onclick={expand_description}
        >
          <Maximize2Icon class="size-3.5" />
          <span class="hidden sm:inline">{m.editor_expand()}</span>
        </Button>
      </div>
    </div>
    <!-- Beside the property sidebar, the editor fills the remaining height. -->
    <div class={wide ? "flex min-h-0 flex-1 flex-col" : "grid w-full gap-4"}>
      <RichTextEditor
        bind:previewing={previewing_description}
        bind:ref={description_ref}
        containerClass={
          wide
            ? "flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-background"
            : "rounded-md border bg-background"
        }
        class={
          wide
            ? "min-h-0 flex-1 px-3 py-2"
            : "editor-auto-height min-h-40 max-h-[min(60vh,36rem)] px-3 py-2"
        }
        placeholder={m.task_description_placeholder()}
        id="description"
        cardReferenceOptions={card_reference_options}
        cardReferenceExcludeId={task.id}
        value={inline_description}
        referenceDismissals={description_reference_dismissals}
        onvaluechange={(content) => {
          task.description = content;
          handle_description_change();
        }}
      />
    </div>
    {#if task.description.length > 0}
      <p class="text-end text-xs text-muted-foreground">
        {m.editor_stats(description_stats)}
      </p>
    {/if}
  </Field.Field>
{/snippet}
