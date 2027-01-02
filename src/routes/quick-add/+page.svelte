<script lang="ts">
  import {
    confirmUnsavedChanges,
    registerUnsavedChanges,
  } from "#lib/unsaved-changes.js";
  import * as m from "#lib/paraglide/messages.js";
  import {
    has_primary_modifier,
    primary_modifier_label,
  } from "#lib/platform.js";
  import {
    parseCommandError,
    translateCommandError,
    type CommandError,
  } from "#lib/command-errors.js";
  import { logger } from "#lib/logger.js";
  import { invoke } from "@tauri-apps/api/core";
  import { emit } from "@tauri-apps/api/event";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { LogicalSize } from "@tauri-apps/api/dpi";
  import { onMount, tick } from "svelte";
  import {
    display_shortcut,
    type GlobalShortcutOverview,
  } from "#lib/global-shortcuts.js";

  import CheckIcon from "@lucide/svelte/icons/check";
  import ListTodoIcon from "@lucide/svelte/icons/list-todo";
  import StickyNoteIcon from "@lucide/svelte/icons/sticky-note";
  import XIcon from "@lucide/svelte/icons/x";

  import { Button } from "#lib/components/ui/button/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import * as Select from "#lib/components/ui/select/index.js";
  import DateTimePicker from "../components/date_time_picker.svelte";
  import {
    date_from_day_number,
    day_number,
    days_to_next_monday,
  } from "../utils/task-date-range";
  import {
    priority_label,
    TASK_PRIORITIES,
    type TaskPriority,
  } from "../type/task.svelte";

  interface ColumnSummary {
    id: number;
    name: string;
  }
  interface BoardsState {
    active_board_id: number;
    boards: Array<{ id: number; name: string }>;
  }

  type CaptureMode = "task" | "note";

  const quick_window = getCurrentWindow();
  const requested_mode = new URLSearchParams(window.location.search).get(
    "mode",
  );
  const mode: CaptureMode = requested_mode === "note" ? "note" : "task";
  $effect(() => {
    void quick_window
      .setTitle(`${mode === "task" ? m.task_new() : m.ui_new_note()} · Cardbe`)
      .catch((error) => logger.warn("quick_add.title_language.failed", error));
  });
  let shortcut = $state<string | null>(null);

  function load_shortcut() {
    const action = mode === "task" ? "quick_task" : "quick_note";
    void invoke<GlobalShortcutOverview>("get_global_shortcuts")
      .then((overview) => {
        const configured = overview.shortcuts.find(
          (status) => status.action === action,
        )?.shortcut;
        shortcut = configured ? display_shortcut(configured) : null;
      })
      .catch((error) => logger.warn("quick_add.shortcut_load.failed", error));
  }

  let columns = $state<ColumnSummary[]>([]);
  let boards = $state<Array<{ id: number; name: string }>>([]);
  let active_board_id = $state<number | null>(null);
  let selected_board_id = $state("");
  let column_id = $state("");
  let title = $state("");
  let details = $state("");
  let priority = $state<TaskPriority | "">("");
  let due_time = $state<Date | undefined>();
  let due_at_midnight = $state<boolean | undefined>();
  let due_open = $state(false);
  // Select items cannot use an empty value, so "no priority" gets a sentinel.
  const PRIORITY_NONE = "none";
  let database_ready = $state(false);
  let loading = $state(mode === "task");
  let saving = $state(false);
  let error = $state<string | CommandError>("");
  const error_message = $derived(
    typeof error === "string" ? error : translateCommandError(error),
  );
  let title_input = $state<HTMLInputElement | null>(null);
  let content_root = $state<HTMLElement | null>(null);

  const can_save = $derived(
    database_ready &&
      !loading &&
      !saving &&
      (mode === "task"
        ? title.trim().length > 0 && column_id.length > 0
        : title.trim().length > 0 || details.trim().length > 0),
  );

  const due_presets = [
    { label: m.workspace_today, days: () => 0 },
    { label: m.quick_add_due_tomorrow, days: () => 1 },
    { label: m.quick_add_due_next_monday, days: days_to_next_monday },
  ];

  /** Sets a due date without a time, counted from the day it is chosen. */
  function set_due_preset(days: (today: Date) => number) {
    const today = new Date();
    due_time = date_from_day_number(day_number(today) + days(today));
    due_at_midnight = undefined;
  }

  function clear_draft() {
    title = "";
    details = "";
    priority = "";
    due_time = undefined;
    due_at_midnight = undefined;
    due_open = false;
  }

  /**
   * Wraps Tab at both ends of the page. Otherwise focus leaves the webview,
   * which Windows reports as the window losing focus, and that hides it.
   */
  function keep_tab_in_window(event: KeyboardEvent) {
    const focused = document.activeElement;
    // Open lists, calendars, and dialogs sit outside the page and move focus
    // themselves.
    if (
      event.defaultPrevented ||
      !content_root ||
      (focused !== document.body && !content_root.contains(focused))
    ) {
      return;
    }
    const stops = [
      ...content_root.querySelectorAll<HTMLElement>("button, input, textarea"),
    ].filter(
      (element) => element.tabIndex >= 0 && !element.matches(":disabled"),
    );
    const edge = event.shiftKey ? stops[0] : stops.at(-1);
    if (focused === edge || focused === document.body) {
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    }
  }

  const window_width = 480;
  let resize_frame: number | undefined;
  let resizing = false;
  let resize_queued = false;
  let mounted = false;
  let column_load_generation = 0;

  function schedule_window_resize() {
    if (!mounted) {
      return;
    }
    if (resize_frame !== undefined) {
      return;
    }
    resize_frame = requestAnimationFrame(() => {
      resize_frame = undefined;
      void resize_window_to_content();
    });
  }

  async function resize_window_to_content() {
    if (!mounted || !content_root?.isConnected) {
      return;
    }
    if (resizing) {
      // Keep only one follow-up pass: ResizeObserver can fire while Windows
      // applies the current size, and the latest DOM state is all that matters.
      resize_queued = true;
      return;
    }

    resizing = true;
    let made_resizable = false;
    try {
      // A non-resizable native window can reject setSize on Windows. Temporarily
      // permit the programmatic resize, then immediately restore the intended
      // locked window. The element has no fixed height: its natural box is the
      // single source of truth for both task and note capture.
      await quick_window.setResizable(true);
      made_resizable = true;
      if (!mounted || !content_root?.isConnected) {
        return;
      }
      const content_height = Math.ceil(
        content_root.getBoundingClientRect().height,
      );
      await quick_window.setSize(new LogicalSize(window_width, content_height));
    } catch (caught) {
      logger.warn("quick_add.window_resize.failed", caught);
    } finally {
      // Do this in finally: a failed setSize must never leave an always-on-top
      // quick window user-resizable.
      if (made_resizable) {
        try {
          await quick_window.setResizable(false);
        } catch (caught) {
          logger.warn("quick_add.window_resize_lock.failed", caught);
        }
      }
      resizing = false;
    }
    if (resize_queued) {
      resize_queued = false;
      schedule_window_resize();
    }
  }

  onMount(() => {
    const unregister_draft = registerUnsavedChanges(
      () => title !== "" || details !== "",
    );
    mounted = true;
    const resize_observer = new ResizeObserver(schedule_window_resize);
    if (content_root) {
      resize_observer.observe(content_root);
    }
    schedule_window_resize();
    void document.fonts?.ready?.then(schedule_window_resize);
    void invoke<unknown>("get_startup_error")
      .then((startup_error) => {
        if (startup_error) {
          error = parseCommandError(startup_error) ?? {
            code: "INTERNAL_ERROR",
          };
          loading = false;
          return;
        }
        database_ready = true;
        load_shortcut();
        if (mode === "task") {
          void load_columns();
        }
      })
      .catch((caught) => {
        error = parseCommandError(caught) ?? { code: "INTERNAL_ERROR" };
        loading = false;
      });
    const handle_focus = () => {
      // Hidden Tauri windows retain their last size, so measure every time one
      // is shown. Do not listen to `window.resize`: setSize itself emits it and
      // would create an unnecessary resize loop.
      schedule_window_resize();
      if (!database_ready) {
        return;
      }
      load_shortcut();
      error = "";
      if (mode === "task") {
        void load_columns(true);
      } else {
        void tick().then(() => title_input?.focus());
      }
    };
    const handle_keydown = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        keep_tab_in_window(event);
        return;
      }
      if (event.key === "Escape") {
        // Escape in an open list or calendar closes only that.
        if (
          event.defaultPrevented ||
          (event.target instanceof Element &&
            event.target.closest(
              "[data-slot='select-content'], [data-slot='popover-content']",
            ))
        ) {
          return;
        }
        event.preventDefault();
        void close_quick_window();
        return;
      }
      if (event.key === "Enter" && has_primary_modifier(event)) {
        event.preventDefault();
        void save();
      }
    };

    window.addEventListener("focus", handle_focus);
    document.addEventListener("keydown", handle_keydown);
    requestAnimationFrame(() => title_input?.focus());
    return () => {
      unregister_draft();
      mounted = false;
      resize_observer.disconnect();
      if (resize_frame !== undefined) {
        cancelAnimationFrame(resize_frame);
      }
      window.removeEventListener("focus", handle_focus);
      document.removeEventListener("keydown", handle_keydown);
    };
  });

  async function load_columns(reset_to_active = false) {
    const generation = ++column_load_generation;
    loading = true;
    try {
      const state = await invoke<BoardsState>("get_boards");
      if (generation !== column_load_generation) {
        return;
      }
      const next_board_id =
        reset_to_active ||
        !selected_board_id ||
        !state.boards.some((board) => String(board.id) === selected_board_id)
          ? String(state.active_board_id)
          : selected_board_id;
      const next_columns = (
        await invoke<Array<ColumnSummary & { tasks: unknown[] }>>(
          "get_board_columns",
          { boardId: Number(next_board_id) },
        )
      ).map(({ id, name }) => ({ id, name }));
      if (generation !== column_load_generation) {
        return;
      }
      boards = state.boards;
      active_board_id = state.active_board_id;
      selected_board_id = next_board_id;
      columns = next_columns;
      const remembered = window.localStorage.getItem(
        `cardbe.quick-add.column-id.${next_board_id}`,
      );
      column_id = next_columns.some(
        (column) => String(column.id) === remembered,
      )
        ? remembered!
        : next_columns[0]
          ? String(next_columns[0].id)
          : "";
    } catch (caught) {
      logger.error("quick_add.load.failed", caught);
      if (generation !== column_load_generation) {
        return;
      }
      error = parseCommandError(caught) ?? { code: "INTERNAL_ERROR" };
    } finally {
      if (generation === column_load_generation) {
        loading = false;
        await tick();
        schedule_window_resize();
        title_input?.focus();
      }
    }
  }

  async function select_board() {
    await load_columns();
  }

  async function close_quick_window() {
    if (!(await confirmUnsavedChanges())) {
      return;
    }
    try {
      await quick_window.hide();
      clear_draft();
    } catch (caught) {
      logger.warn("quick_add.window_hide.failed", caught);
    }
  }

  async function save() {
    if (!can_save) {
      return;
    }
    saving = true;
    error = "";
    try {
      if (mode === "task") {
        const selected_column_id = Number(column_id);
        await invoke<number>("add_task_to_board", {
          boardId: Number(selected_board_id),
          columnId: selected_column_id,
          task: {
            id: -1,
            title: title.trim(),
            description: details.trim(),
            color: "",
            start_time: 0,
            due_time: due_time?.getTime() ?? null,
            ...(due_at_midnight ? { due_at_midnight } : {}),
            labels: [],
            items: [],
            recurrence: null,
            ...(priority ? { priority } : {}),
          },
        });
        window.localStorage.setItem(
          `cardbe.quick-add.column-id.${selected_board_id}`,
          column_id,
        );
      } else {
        await invoke("create_quick_note", {
          title: title.trim(),
          content: details.trim(),
        });
      }

      await emit("cardbe:data-changed", {
        kind: mode,
        boardId: mode === "task" ? Number(selected_board_id) : undefined,
      });
      clear_draft();
      await close_quick_window();
    } catch (caught) {
      logger.error(
        mode === "task"
          ? "quick_add.task_save.failed"
          : "quick_add.note_save.failed",
        caught,
      );
      error = parseCommandError(caught) ?? { code: "INTERNAL_ERROR" };
      await tick();
      schedule_window_resize();
      title_input?.focus();
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head>
  <title>{mode === "task" ? m.task_new() : m.ui_new_note()} · Cardbe</title>
</svelte:head>

<main
  bind:this={content_root}
  class="flex select-none flex-col bg-background p-4 pb-6 text-foreground"
>
  <header class="mb-3 shrink-0 flex items-center justify-between">
    <div class="flex items-center gap-3">
      <div
        class="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground"
      >
        {#if mode === "task"}
          <ListTodoIcon class="size-4" />
        {:else}
          <StickyNoteIcon class="size-4" />
        {/if}
      </div>
      <div>
        <h1 class="text-base font-semibold tracking-tight">
          {mode === "task" ? m.task_new() : m.ui_new_note()}
        </h1>
        {#if shortcut}
          <p class="mt-0.5 text-xs text-muted-foreground">{shortcut}</p>
        {/if}
      </div>
    </div>
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={m.ui_close_quick_add()}
      onclick={close_quick_window}
    >
      <XIcon />
    </Button>
  </header>

  <form
    class="flex flex-none flex-col gap-3"
    onsubmit={(event) => event.preventDefault()}
  >
    <div class={mode === "task" ? "grid gap-1.5" : undefined}>
      {#if mode === "task"}
        <label
          for="quick-add-task-title"
          class="text-xs font-medium text-muted-foreground"
        >
          {m.ui_task()}
        </label>
      {/if}
      <Input
        id={mode === "task" ? "quick-add-task-title" : undefined}
        bind:ref={title_input}
        bind:value={title}
        maxlength={200}
        placeholder={
          mode === "task" ? m.ui_what_needs_doing() : m.ui_note_title_optional()
        }
        aria-label={mode === "task" ? m.ui_task_title() : m.note_name()}
        autocomplete="off"
        class="focus-visible:shadow-none focus-visible:ring-2 focus-visible:ring-ring/40"
      />
    </div>

    {#if mode === "task"}
      <div class="grid gap-1.5">
        <label
          for="quick-add-board"
          class="text-xs font-medium text-muted-foreground"
        >
          {m.ui_add_to_board()}
        </label>
        <Select.Root
          type="single"
          bind:value={selected_board_id}
          disabled={saving || boards.length === 0}
          onValueChange={() => void select_board()}
        >
          <Select.Trigger
            id="quick-add-board"
            class="w-full data-[size=default]:h-10 bg-background focus-visible:shadow-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <span class="truncate">
              {boards.find((target) => String(target.id) === selected_board_id)
                ?.name ?? ""}
            </span>
          </Select.Trigger>
          <Select.Content>
            {#each boards as target (target.id)}
              <Select.Item value={String(target.id)} label={target.name} />
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
      <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,9rem)] gap-3">
        <div class="grid gap-1.5">
          <label
            for="quick-add-column"
            class="text-xs font-medium text-muted-foreground"
          >
            {m.ui_add_to_column()}
          </label>
          <Select.Root
            type="single"
            bind:value={column_id}
            disabled={loading || columns.length === 0}
          >
            <Select.Trigger
              id="quick-add-column"
              aria-label={m.ui_task_column()}
              class="w-full data-[size=default]:h-10 bg-background focus-visible:shadow-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <span class="truncate">
                {columns.length === 0
                  ? m.ui_no_columns_yet()
                  : (columns.find((column) => String(column.id) === column_id)
                      ?.name ?? "")}
              </span>
            </Select.Trigger>
            <Select.Content>
              {#each columns as column (column.id)}
                <Select.Item value={String(column.id)} label={column.name} />
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div class="grid gap-1.5">
          <label
            for="quick-add-priority"
            class="text-xs font-medium text-muted-foreground"
          >
            {m.task_priority()}
          </label>
          <Select.Root
            type="single"
            bind:value={
              () => priority || PRIORITY_NONE,
              (next) =>
                (priority =
                  next === PRIORITY_NONE ? "" : (next as TaskPriority))
            }
            disabled={saving}
          >
            <Select.Trigger
              id="quick-add-priority"
              class="w-full data-[size=default]:h-10 bg-background focus-visible:shadow-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <span class="truncate">
                {priority ? priority_label(priority) : m.task_priority_none()}
              </span>
            </Select.Trigger>
            <Select.Content>
              <Select.Item
                value={PRIORITY_NONE}
                label={m.task_priority_none()}
              />
              {#each [...TASK_PRIORITIES].reverse() as level (level)}
                <Select.Item value={level} label={priority_label(level)} />
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      </div>
      <div class="grid gap-1.5">
        <span
          id="quick-add-due-label"
          class="text-xs font-medium text-muted-foreground"
        >
          {m.explorer_due_label()}
        </span>
        <div class="flex items-center justify-between gap-2">
          <div class="w-52 shrink-0">
            <DateTimePicker
              bind:value={due_time}
              bind:at_midnight={due_at_midnight}
              bind:open={due_open}
              side="right"
              disabled={saving}
              labelledby="quick-add-due-label"
            />
          </div>
          <div class="flex min-w-0 items-center">
            {#each due_presets as preset (preset.label)}
              <Button
                variant="ghost"
                size="sm"
                class="px-2 text-xs text-muted-foreground"
                disabled={saving}
                onclick={() => set_due_preset(preset.days)}
              >
                {preset.label()}
              </Button>
            {/each}
          </div>
        </div>
      </div>
    {/if}

    <Textarea
      bind:value={details}
      class="h-20 min-h-20 flex-none resize-none focus-visible:shadow-none focus-visible:ring-2 focus-visible:ring-ring/40"
      placeholder={
        mode === "task" ? m.ui_details_optional() : m.ui_capture_your_thought()
      }
      aria-label={mode === "task" ? m.task_details_label() : m.note_content()}
    />

    <div
      class="flex min-h-10 shrink-0 items-end justify-between gap-3 bg-background pt-1"
    >
      <div aria-live="polite" class="text-xs">
        {#if error}
          <span class="text-destructive">{error_message}</span>
        {:else if mode === "task" && !loading && columns.length === 0}
          <span class="text-muted-foreground">
            {m.ui_create_a_column_in_cardbe_before_adding_a_task()}
          </span>
        {:else}
          <span class="text-muted-foreground">
            {m.ui_modifier_enter_to_add_esc_to_close({
              modifier: primary_modifier_label,
            })}
          </span>
        {/if}
      </div>
      <Button
        type="button"
        size="sm"
        disabled={!can_save}
        onclick={() => void save()}
      >
        <CheckIcon />
        {saving ? m.ui_saving() : m.common_add()}
      </Button>
    </div>
  </form>
</main>
