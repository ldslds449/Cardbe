<script lang="ts">
  import { tick, type ComponentProps } from "svelte";
  import { DragDropProvider, PointerSensor } from "@dnd-kit-svelte/svelte";
  import { distance_activation_constraint } from "../dnd/activation";
  import SortableTab from "../dnd/sortable_tab.svelte";
  import { view_preferences } from "../../view-preferences.svelte";
  import { m } from "#lib/paraglide/messages.js";
  import {
    primary_modifier_aria,
    primary_shortcut_label,
  } from "#lib/platform.js";
  import "#lib/i18n/locale.svelte.js";
  import WorkflowIcon from "@lucide/svelte/icons/workflow";
  import CalendarDaysIcon from "@lucide/svelte/icons/calendar-days";
  import ChartGanttIcon from "@lucide/svelte/icons/chart-gantt";
  import ChartNoAxesCombinedIcon from "@lucide/svelte/icons/chart-no-axes-combined";
  import Columns3Icon from "@lucide/svelte/icons/columns-3";
  import TableIcon from "@lucide/svelte/icons/table";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { ScrollArea } from "#lib/components/ui/scroll-area/index.js";
  import { reordered_ids, type WorkspaceView } from "./workspace";
  import type { BoardRole } from "../../board.svelte";
  import { formatDateTime } from "#lib/i18n/index.js";

  let {
    selected_view,
    active_board_name,
    shared_role = "owner",
    sync_status = "local",
    last_synced_at,
    onSync,
    onSwitchView,
  }: {
    selected_view: WorkspaceView;
    active_board_name: string;
    shared_role?: BoardRole;
    sync_status?: string;
    last_synced_at?: number;
    onSync?: () => void;
    onSwitchView: (view: WorkspaceView) => void;
  } = $props();

  const VIEWS: Record<
    WorkspaceView,
    { label: () => string; icon: typeof Columns3Icon }
  > = {
    board: { label: m.board_title, icon: Columns3Icon },
    calendar: { label: m.workspace_calendar, icon: CalendarDaysIcon },
    gantt: { label: m.workspace_gantt, icon: ChartGanttIcon },
    flow: { label: m.workspace_flow, icon: WorkflowIcon },
    table: { label: m.workspace_table, icon: TableIcon },
    statistics: {
      label: m.workspace_statistics,
      icon: ChartNoAxesCombinedIcon,
    },
  };

  // Keyboard users reorder with Alt+Arrow, so only pointers drag.
  const sensors = [
    PointerSensor.configure({
      activationConstraints: () => [distance_activation_constraint(8)] as never,
    }),
  ];
  type DragProps = ComponentProps<typeof DragDropProvider>;
  const TAB_TYPE = "workspace-view";
  let tab_list = $state<HTMLElement | null>(null);
  let drag_order = $state.raw<WorkspaceView[] | null>(null);
  const shown_views = $derived(drag_order ?? view_preferences.workspace_views);

  function drag_over(
    event: Parameters<NonNullable<DragProps["onDragOver"]>>[0],
  ) {
    const { source, target } = event.operation;
    if (source?.type === TAB_TYPE && target?.type === TAB_TYPE) {
      drag_order =
        reordered_ids(
          shown_views,
          source.id as WorkspaceView,
          target.id as WorkspaceView,
        ) ?? drag_order;
    }
  }
  function drag_end(event: Parameters<NonNullable<DragProps["onDragEnd"]>>[0]) {
    const order = drag_order;
    drag_order = null;
    if (!event.canceled && order) {
      view_preferences.set("view_order", order);
    }
  }
  async function tab_keydown(event: KeyboardEvent, view: WorkspaceView) {
    if (
      !event.altKey ||
      (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
    ) {
      return;
    }
    event.preventDefault();
    const views = view_preferences.workspace_views;
    const offset = event.key === "ArrowLeft" ? -1 : 1;
    const order = reordered_ids(
      views,
      view,
      views[views.indexOf(view) + offset],
    );
    if (order) {
      view_preferences.set("view_order", order);
      // Moving the tab in the list drops its focus.
      await tick();
      tab_list
        ?.querySelector<HTMLElement>(`[data-workspace-view="${view}"]`)
        ?.focus();
    }
  }
</script>

<div
  class="flex h-10 shrink-0 items-end border-b px-4"
  aria-label={m.workspace_navigation()}
>
  <!-- Tabs scroll sideways when the board area narrows, such as beside the
       notes panel. -->
  <ScrollArea
    class="h-full min-w-0 flex-1"
    orientation="horizontal"
    scrollbarXClasses="h-1.5"
  >
    <DragDropProvider {sensors} onDragOver={drag_over} onDragEnd={drag_end}>
      <div
        bind:this={tab_list}
        class="flex h-10 w-max items-end"
        aria-label={m.workspace_views()}
        role="tablist"
      >
        {#each shown_views as id, index (id)}
          {@const view = VIEWS[id]}
          {@const Icon = view.icon}
          <SortableTab
            type={TAB_TYPE}
            {id}
            {index}
            disabled={false}
            class="h-10"
          >
            {#snippet children(handle)}
              <Button
                {@attach handle}
                data-workspace-view={id}
                variant="ghost"
                class={`h-10 rounded-none border-b-2 px-4 text-sm transition-colors ${selected_view === id ? "border-b-primary text-foreground" : "border-b-transparent text-muted-foreground hover:text-foreground"}`}
                role="tab"
                aria-selected={selected_view === id}
                aria-keyshortcuts={`${primary_modifier_aria}+${index + 1} Alt+ArrowLeft Alt+ArrowRight`}
                title={m.workspace_view_shortcut({
                  view: view.label(),
                  shortcut: primary_shortcut_label(String(index + 1)),
                })}
                onclick={() => onSwitchView(id)}
                onkeydown={(event) => void tab_keydown(event, id)}
              >
                <Icon />
                {view.label()}
              </Button>
            {/snippet}
          </SortableTab>
        {/each}
      </div>
    </DragDropProvider>
  </ScrollArea>

  <div
    class="ml-2 flex min-w-0 max-w-[45%] shrink-0 self-center items-center gap-2 text-sm"
    aria-label={m.workspace_current_board({ name: active_board_name })}
  >
    <span
      class="truncate font-medium text-foreground"
      title={active_board_name}
    >
      {active_board_name}
    </span>
    {#if shared_role !== "owner" || onSync}
      <Badge variant="secondary" class="hidden shrink-0 sm:inline-flex">
        {shared_role === "viewer" ? m.share_read_only() : m.share_can_edit()}
      </Badge>
      {#if sync_status === "conflict"}
        <Badge variant="destructive" class="shrink-0">
          {m.share_conflict()}
        </Badge>
      {:else}
        <span class="hidden shrink-0 text-xs text-muted-foreground lg:inline">
          {sync_status === "syncing"
            ? m.share_syncing()
            : sync_status === "pending"
              ? m.share_pending()
              : sync_status === "error"
                ? m.share_sync_error()
                : last_synced_at
                  ? m.share_synced_at({
                      time: formatDateTime(last_synced_at, {
                        hour: "numeric",
                        minute: "2-digit",
                      }),
                    })
                  : m.share_background()}
        </span>
      {/if}
    {/if}
    {#if onSync}
      <Button
        size="icon-sm"
        variant="ghost"
        disabled={sync_status === "syncing" || sync_status === "conflict"}
        onclick={onSync}
        aria-label={m.share_sync_board()}
        title={
          sync_status === "conflict"
            ? m.share_resolve_conflict()
            : m.share_sync()
        }
      >
        <RefreshCwIcon
          class={sync_status === "syncing" ? "animate-spin" : ""}
        />
      </Button>
    {/if}
  </div>
</div>
