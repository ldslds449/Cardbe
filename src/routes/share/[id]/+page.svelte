<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import {
    getLocale,
    language,
    applyLanguagePreference,
    isLanguagePreference,
  } from "#lib/i18n/index.js";
  import * as Select from "#lib/components/ui/select/index.js";
  import {
    parseCommandError,
    translateCommandError,
    type CommandError,
  } from "#lib/command-errors.js";
  import { logger } from "#lib/logger.js";
  import { onMount } from "svelte";
  import { toggleTheme as toggleMode } from "#lib/theme/theme-manager.svelte.js";
  import CalendarDaysIcon from "@lucide/svelte/icons/calendar-days";
  import KanbanIcon from "@lucide/svelte/icons/kanban";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import SearchIcon from "@lucide/svelte/icons/search";
  import MoonIcon from "@lucide/svelte/icons/moon";
  import SunIcon from "@lucide/svelte/icons/sun";
  import WifiIcon from "@lucide/svelte/icons/wifi";

  import { Button } from "#lib/components/ui/button/index.js";
  import { ScrollArea } from "#lib/components/ui/scroll-area/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import CalendarView from "../../components/calendar/calendar_view.svelte";
  import ViewTaskDialog from "../../components/dialog/view_task_dialog.svelte";
  import ReadonlyBoardView from "../../components/share/readonly_board_view.svelte";
  import { deserialize_column, type Column } from "../../type/column.svelte";
  import type { Task } from "../../type/task.svelte";
  import type { ShareSnapshot } from "../../share";

  type PublicShareResponse = {
    id: string;
    updated_at: string;
    expires_at: string | null;
    snapshot: ShareSnapshot;
  };

  let loading = $state(true);
  let share_error = $state<CommandError | null>(null);
  let response = $state<PublicShareResponse | null>(null);
  let columns = $state<Column[]>([]);
  let search_text = $state("");
  let active_view = $state("board");
  let selected_task = $state<Task | null>(null);
  let task_dialog_open = $state(false);
  let calendar_visible_date = $state(new Date());
  let calendar_view_mode = $state<"month" | "week">("month");
  let refresh_in_progress = $state(false);
  let last_checked_at = $state<Date | null>(null);
  let refresh_share: () => Promise<void> = async () => {};

  let all_tasks = $derived(columns.flatMap((column) => column.tasks));
  let matching_task_count = $derived(
    all_tasks.filter((task) => {
      const search = search_text.trim().toLocaleLowerCase();
      if (!search) {
        return true;
      }
      return [
        task.title,
        task.description,
        ...task.labels,
        ...task.items.map((item) => item.text),
      ].some((value) => value.toLocaleLowerCase().includes(search));
    }).length,
  );

  function open_task(task: Task) {
    selected_task = task;
    task_dialog_open = true;
  }

  const language_storage_key = "cardbe.share.language";
  function change_language(value: string) {
    if (!isLanguagePreference(value)) {
      return;
    }
    applyLanguagePreference(value);
    try {
      localStorage.setItem(language_storage_key, value);
    } catch (error) {
      logger.warn("share.language_save.failed", error);
    }
  }

  function apply_response(body: PublicShareResponse) {
    if (body.updated_at === response?.updated_at) {
      return;
    }
    response = body;
    columns = body.snapshot.columns.map((column) => deserialize_column(column));
    if (selected_task) {
      selected_task =
        columns
          .flatMap((column) => column.tasks)
          .find((task) => task.id === selected_task?.id) ?? null;
      if (!selected_task) {
        task_dialog_open = false;
      }
    }
  }

  onMount(() => {
    try {
      applyLanguagePreference(localStorage.getItem(language_storage_key));
    } catch (error) {
      logger.warn("share.language_load.failed", error);
    }
    const controller = new AbortController();
    const open_card = (event: Event) => {
      const task_id = (event as CustomEvent<{ taskId?: string }>).detail
        ?.taskId;
      const task = all_tasks.find((candidate) => candidate.id === task_id);
      if (task) {
        open_task(task);
      }
    };
    window.addEventListener("cardbe:open-card", open_card);

    const id = window.location.pathname.split("/").filter(Boolean).at(-1) ?? "";
    refresh_share = async () => {
      if (refresh_in_progress) {
        return;
      }
      refresh_in_progress = true;
      try {
        const result = await fetch(`/api/shares/${encodeURIComponent(id)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const body = await result.json();
        if (!result.ok) {
          throw body;
        }
        apply_response(body as PublicShareResponse);
        share_error = null;
        last_checked_at = new Date();
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        logger.warn("share.public_refresh.failed", error);
        response = null;
        columns = [];
        selected_task = null;
        task_dialog_open = false;
        share_error = parseCommandError(error) ?? { code: "INTERNAL_ERROR" };
      } finally {
        loading = false;
        refresh_in_progress = false;
      }
    };

    void refresh_share();
    const refresh_interval = window.setInterval(
      () => void refresh_share(),
      180_000,
    );

    return () => {
      window.clearInterval(refresh_interval);
      controller.abort();
      window.removeEventListener("cardbe:open-card", open_card);
    };
  });
</script>

<svelte:head>
  <title>
    {response
      ? `${response.snapshot.title} · Cardbe`
      : share_error
        ? m.ui_share_unavailable_cardbe()
        : m.ui_loading_shared_board()}
  </title>
  <meta name="robots" content="noindex,nofollow" />
</svelte:head>

{#snippet theme_toggle()}
  <Select.Root
    type="single"
    value={language.preference}
    onValueChange={change_language}
  >
    <Select.Trigger aria-label={m.settings_language()} class="shrink-0">
      {language.preference === "en"
        ? "English"
        : language.preference === "zh-TW"
          ? "繁體中文"
          : language.preference === "zh-CN"
            ? "简体中文"
            : m.settings_language_system()}
    </Select.Trigger>
    <Select.Content>
      <Select.Item value="system">{m.settings_language_system()}</Select.Item>
      <Select.Item value="en">English</Select.Item>
      <Select.Item value="zh-TW">繁體中文</Select.Item>
      <Select.Item value="zh-CN">简体中文</Select.Item>
    </Select.Content>
  </Select.Root>
  <Button
    onclick={toggleMode}
    variant="outline"
    size="icon"
    class="relative shrink-0"
    aria-label={m.settings_theme_toggle()}
    title={m.settings_theme_toggle()}
  >
    <SunIcon
      class="h-[1.2rem] w-[1.2rem] rotate-0 scale-100 !transition-all dark:-rotate-90 dark:scale-0"
    />
    <MoonIcon
      class="absolute h-[1.2rem] w-[1.2rem] rotate-90 scale-0 !transition-all dark:rotate-0 dark:scale-100"
    />
  </Button>
{/snippet}

{#if loading}
  <main class="relative grid min-h-screen place-items-center bg-muted/30 p-6">
    <div class="absolute right-4 top-4 flex items-center gap-2">
      {@render theme_toggle()}
    </div>
    <div
      class="flex items-center gap-3 text-sm text-muted-foreground"
      role="status"
    >
      <span
        class="size-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
      ></span>
      {m.ui_loading_shared_board()}
    </div>
  </main>
{:else if share_error || !response}
  <main class="relative grid min-h-screen place-items-center bg-muted/30 p-6">
    <div class="absolute right-4 top-4 flex items-center gap-2">
      {@render theme_toggle()}
    </div>
    <section
      class="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm"
    >
      <h1 class="text-xl font-semibold">{m.ui_share_unavailable()}</h1>
      <p class="mt-2 text-sm text-muted-foreground">
        {share_error
          ? translateCommandError(share_error)
          : m.ui_this_share_no_longer_exists()}
      </p>
      <Button
        class="mt-5"
        variant="outline"
        disabled={refresh_in_progress}
        onclick={() => void refresh_share()}
      >
        <RefreshCwIcon
          class={refresh_in_progress ? "size-4 animate-spin" : "size-4"}
        />
        {m.ui_try_again()}
      </Button>
    </section>
  </main>
{:else}
  <main class="flex h-screen min-h-0 flex-col overflow-hidden bg-background">
    <header
      class="z-30 shrink-0 border-b bg-background/95 px-5 py-3 shadow-xs backdrop-blur"
    >
      <div class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div class="min-w-0 sm:row-span-2">
          <div
            class="flex items-center gap-2 text-xs font-medium text-muted-foreground"
          >
            <WifiIcon class="size-3.5" />
            {m.ui_live_read_only_lan_share()}
          </div>
          <h1
            class="truncate text-xl font-semibold tracking-tight"
            title={response.snapshot.title}
          >
            {response.snapshot.title}
          </h1>
          <p class="text-xs text-muted-foreground">
            {m.share_published_date({
              date: new Date(response.updated_at).toLocaleString(getLocale()),
            })}
          </p>
        </div>

        <div class="flex items-center justify-end gap-2">
          {@render theme_toggle()}
        </div>

        <div
          class="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1 sm:col-start-2"
        >
          <label class="relative min-w-0 flex-1 sm:w-72">
            <SearchIcon
              class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              bind:value={search_text}
              type="search"
              class="pl-9"
              placeholder={m.board_search_tasks()}
              aria-label={m.ui_search_shared_board()}
            />
          </label>
          <Button
            variant="outline"
            size="icon"
            disabled={refresh_in_progress}
            onclick={() => void refresh_share()}
            aria-label={m.ui_refresh_shared_board()}
            title={
              last_checked_at
                ? m.share_refresh_checked({
                    time: last_checked_at.toLocaleTimeString(getLocale()),
                  })
                : m.ui_refresh_now()
            }
          >
            <RefreshCwIcon
              class={refresh_in_progress ? "size-4 animate-spin" : "size-4"}
            />
          </Button>
        </div>
      </div>

      <div class="mt-3 flex items-center justify-between gap-3">
        <div
          class="relative grid w-56 grid-cols-2 rounded-xl border bg-muted p-1 shadow-inner"
          role="tablist"
          aria-label={m.ui_shared_board_view()}
        >
          <Button
            variant={active_view === "board" ? "default" : "ghost"}
            size="sm"
            class={`z-10 w-full gap-1.5 transition-colors ${active_view === "board" ? "shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            role="tab"
            aria-selected={active_view === "board"}
            aria-current={active_view === "board" ? "page" : undefined}
            onclick={() => (active_view = "board")}
          >
            <KanbanIcon class="size-4" />{m.board_title()}
          </Button>
          <Button
            variant={active_view === "calendar" ? "default" : "ghost"}
            size="sm"
            class={`z-10 w-full gap-1.5 transition-colors ${active_view === "calendar" ? "shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            role="tab"
            aria-selected={active_view === "calendar"}
            aria-current={active_view === "calendar" ? "page" : undefined}
            onclick={() => (active_view = "calendar")}
          >
            <CalendarDaysIcon class="size-4" />{m.workspace_calendar()}
          </Button>
        </div>
        <span class="text-xs tabular-nums text-muted-foreground">
          {m.ui_viewing()}
          <strong class="font-medium text-foreground">
            {active_view === "board" ? m.board_title() : m.workspace_calendar()}
          </strong>
          ·
          {m.share_viewing_count({
            visible: matching_task_count,
            total: all_tasks.length,
          })}
        </span>
      </div>
    </header>

    <ScrollArea class="min-h-0 flex-1" orientation="both">
      {#key active_view}
        <div class="min-h-full animate-in fade-in-0 duration-200">
          {#if active_view === "calendar"}
            <CalendarView
              {columns}
              {search_text}
              read_only
              bind:visible_date={calendar_visible_date}
              bind:view_mode={calendar_view_mode}
              show_archived={false}
              show_recurring_previews={false}
              onViewTask={open_task}
            />
          {:else}
            <ReadonlyBoardView {columns} {search_text} onViewTask={open_task} />
          {/if}
        </div>
      {/key}
    </ScrollArea>
  </main>

  <ViewTaskDialog bind:open={task_dialog_open} task={selected_task} />
{/if}
