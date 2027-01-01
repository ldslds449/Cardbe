<script lang="ts">
  import {
    parseCommandError,
    translateCommandError,
  } from "#lib/command-errors.js";
  import { formatNumber } from "#lib/i18n/index.js";
  import * as m from "#lib/paraglide/messages.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Checkbox } from "#lib/components/ui/checkbox/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { ScrollArea } from "#lib/components/ui/scroll-area/index.js";
  import { logger } from "#lib/logger.js";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { tick, untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import {
    next_frame,
    save_export,
    type ExportFormat,
    type ExportTheme,
  } from "../../utils/export-render";
  import { view_preferences } from "../../view-preferences.svelte";
  import MonthPicker from "../calendar/month_picker.svelte";
  import LargeExportDialog from "./large_export_dialog.svelte";
  import type { GanttRow, GanttScale } from "../gantt/gantt";
  import {
    count_export_tasks,
    create_canvas_measure,
    default_export_range,
    draw_gantt_canvas,
    export_range_label,
    is_large_gantt_export,
    gantt_png_size,
    layout_gantt_export,
    MAX_EXPORT_MONTHS,
    month_value,
    normalize_export_range,
    parse_month_value,
    render_gantt_export,
    type GanttExportOptions,
    type GanttExportPaper,
  } from "../gantt/gantt-export";

  const PREFERENCES_KEY = "cardbe-gantt-export-preferences-v1";
  const PREVIEW_HEIGHT = 280;
  // Wide timelines are cropped rather than shrunk until unreadable.
  const MIN_PREVIEW_SCALE = 0.4;

  let {
    open = $bindable(),
    board_name,
    rows,
    today,
    view_scale,
  }: {
    open: boolean;
    board_name: string;
    /** The rows shown in the view, after its search and archived filters. */
    rows: GanttRow[];
    today: Date;
    view_scale: GanttScale;
  } = $props();

  let format = $state<ExportFormat>("png");
  let theme = $state<ExportTheme>("light");
  let scale = $state<GanttScale>("day");
  let paper = $state<GanttExportPaper>("a4");
  let dpi = $state(150);
  let show_title = $state(true);
  let show_details = $state(true);
  let show_bar_titles = $state(true);
  let start_month = $state("");
  let end_month = $state("");
  let exporting = $state(false);
  let initialized = $state(false);
  let preview_width = $state(0);
  let preview_canvas = $state<HTMLCanvasElement | null>(null);

  const title = $derived(board_name.trim() || m.workspace_gantt());
  const range = $derived.by(() => {
    const start = parse_month_value(start_month);
    const end = parse_month_value(end_month);
    return start === null || end === null
      ? default_export_range(rows, today)
      : normalize_export_range(start, end);
  });
  const options = $derived<GanttExportOptions>({
    format,
    theme,
    scale,
    paper,
    dpi: valid_dpi(dpi),
    show_title,
    show_details,
    show_bar_titles,
    week_start: view_preferences.values.week_start,
  });
  const task_count = $derived(
    open && initialized ? count_export_tasks(rows, range) : 0,
  );
  const pages = $derived(
    open && initialized
      ? layout_gantt_export(
          { title, rows, range, today },
          options,
          create_canvas_measure(),
        )
      : [],
  );
  const large = $derived(is_large_gantt_export(pages, options));
  const large_warning = $derived(
    format === "pdf" ? m.gantt_export_pdf_large() : m.gantt_export_png_large(),
  );
  let large_confirm_open = $state(false);
  const png_size = $derived(
    pages[0] ? gantt_png_size(pages[0], options.dpi) : null,
  );

  function valid_dpi(value: number): number {
    return Math.min(300, Math.max(72, Math.round(Number(value) || 150)));
  }

  function initialize() {
    let stored: Partial<GanttExportOptions> = {};
    try {
      stored = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}") ?? {};
    } catch (error) {
      logger.debug("gantt.export_preferences_load.failed", { error });
    }
    format = stored.format === "pdf" ? "pdf" : "png";
    theme =
      stored.theme === "dark" || stored.theme === "light"
        ? stored.theme
        : document.documentElement.classList.contains("dark")
          ? "dark"
          : "light";
    paper =
      stored.paper === "fit" || stored.paper === "a3" ? stored.paper : "a4";
    dpi = valid_dpi(stored.dpi ?? 150);
    show_title = stored.show_title ?? true;
    show_details = stored.show_details ?? true;
    show_bar_titles = stored.show_bar_titles ?? true;
    scale = view_scale;
    const initial = default_export_range(rows, today);
    start_month = month_value(initial.start_month);
    end_month = month_value(initial.end_month);
  }

  function save_preferences() {
    try {
      localStorage.setItem(
        PREFERENCES_KEY,
        JSON.stringify({
          format,
          theme,
          paper,
          dpi: options.dpi,
          show_title,
          show_details,
          show_bar_titles,
        }),
      );
    } catch (error) {
      logger.debug("gantt.export_preferences_save.failed", { error });
      // Exporting still works when storage is unavailable.
    }
  }

  $effect(() => {
    if (open) {
      untrack(() => {
        initialize();
        initialized = true;
      });
    } else {
      initialized = false;
    }
  });

  // Shows the range actually exported when the picked one is reversed or long.
  function sync_months() {
    const next = range;
    start_month = month_value(next.start_month);
    end_month = month_value(next.end_month);
  }

  // The preview draws the exported layout itself.
  $effect(() => {
    const canvas = preview_canvas;
    const page = pages[0];
    if (!canvas || !page || preview_width <= 0) {
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    const zoom = Math.min(
      1,
      Math.max(MIN_PREVIEW_SCALE, preview_width / page.width),
    );
    const width = Math.min(preview_width, page.width * zoom);
    const height = Math.min(PREVIEW_HEIGHT, page.height * zoom);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    if (context) {
      context.scale(ratio * zoom, ratio * zoom);
      draw_gantt_canvas(context, page);
    }
  });

  async function export_gantt(confirmed = false) {
    if (exporting || pages.length === 0) {
      return;
    }
    if (large && !confirmed) {
      large_confirm_open = true;
      return;
    }
    exporting = true;
    save_preferences();
    const requested_pages = pages;
    const requested_options = options;
    const filename = `${title} - ${export_range_label(range)}`;
    await tick();
    await next_frame();
    try {
      const blob = await render_gantt_export(
        requested_pages,
        requested_options,
      );
      if (
        await save_export(blob, filename, requested_options.format, "gantt")
      ) {
        toast.success(
          m.gantt_export_success({
            format: requested_options.format.toUpperCase(),
          }),
        );
        open = false;
      }
    } catch (error) {
      logger.error("gantt.export.failed", error);
      toast.error(
        parseCommandError(error)
          ? translateCommandError(error)
          : error instanceof Error &&
              error.message === m.export_too_large_error()
            ? error.message
            : m.gantt_export_error(),
      );
    } finally {
      exporting = false;
    }
  }
</script>

{#snippet choices(
  label: string,
  value: string,
  items: [string, string][],
  onSelect: (value: string) => void,
)}
  <fieldset class="grid gap-2" disabled={exporting}>
    <legend class="mb-2 text-sm font-medium">{label}</legend>
    <div
      class="flex h-9 items-stretch overflow-hidden rounded-md border bg-background"
    >
      {#each items as [id, text] (id)}
        <Button
          variant={value === id ? "secondary" : "ghost"}
          size="sm"
          class="h-full flex-1 rounded-none border-0 border-r shadow-none last:border-r-0 focus-visible:z-10"
          aria-pressed={value === id}
          onclick={() => onSelect(id)}
        >
          {text}
        </Button>
      {/each}
    </div>
  </fieldset>
{/snippet}

<Dialog.Root bind:open>
  <Dialog.Content
    class="flex max-h-[94vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
  >
    <Dialog.Header class="shrink-0 px-6 pb-4 pt-6">
      <Dialog.Title>{m.gantt_export_title()}</Dialog.Title>
      <Dialog.Description>{m.gantt_export_description()}</Dialog.Description>
    </Dialog.Header>

    <ScrollArea class="flex min-h-0 flex-1 flex-col">
      <div class="grid gap-4 px-6 pb-6 pt-2">
        <div
          class="grid gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-2"
        >
          <label class="grid gap-1.5 text-sm font-medium">
            {m.ui_start_month()}
            <MonthPicker
              bind:value={start_month}
              onValueChange={sync_months}
              disabled={exporting}
            />
          </label>
          <label class="grid gap-1.5 text-sm font-medium">
            {m.ui_end_month()}
            <MonthPicker
              bind:value={end_month}
              onValueChange={sync_months}
              disabled={exporting}
            />
          </label>
          <p class="text-xs text-muted-foreground sm:col-span-2">
            {m.gantt_summary({ count: task_count })} ·
            {m.export_max_months({
              count: MAX_EXPORT_MONTHS,
            })}
          </p>
        </div>

        <div
          class="grid gap-4 rounded-lg border bg-muted/20 p-3 sm:grid-cols-2"
        >
          {@render choices(
            m.ui_format(),
            format,
            [
              ["png", "PNG"],
              ["pdf", "PDF"],
            ],
            (value) => (format = value as ExportFormat),
          )}
          {@render choices(
            m.gantt_scale(),
            scale,
            [
              ["day", m.gantt_scale_day()],
              ["week", m.gantt_scale_week()],
              ["month", m.gantt_scale_month()],
            ],
            (value) => (scale = value as GanttScale),
          )}
          {@render choices(
            m.ui_theme(),
            theme,
            [
              ["light", m.ui_light()],
              ["dark", m.ui_dark()],
            ],
            (value) => (theme = value as ExportTheme),
          )}
          {#if format === "png"}
            <label class="grid content-start gap-2 text-sm font-medium">
              DPI
              <Input
                type="number"
                min="72"
                max="300"
                step="1"
                bind:value={dpi}
                disabled={exporting}
                onfocusout={() => (dpi = valid_dpi(dpi))}
              />
            </label>
          {:else}
            <div>
              {@render choices(
                m.ui_pdf_page_size(),
                paper,
                [
                  ["fit", m.ui_fit_content()],
                  ["a4", m.export_a4_landscape()],
                  ["a3", m.export_a3_landscape()],
                ],
                (value) => (paper = value as GanttExportPaper),
              )}
              {#if paper !== "fit"}
                <p class="mt-1.5 text-xs text-muted-foreground">
                  {m.gantt_export_paper_hint()}
                </p>
              {/if}
            </div>
          {/if}
          <div class="flex flex-wrap gap-x-6 gap-y-2 sm:col-span-2">
            <label class="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox bind:checked={show_title} disabled={exporting} />
              {m.export_show_title()}
            </label>
            <label class="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox bind:checked={show_details} disabled={exporting} />
              {m.ui_show_entry_count_and_date()}
            </label>
            <label class="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox bind:checked={show_bar_titles} disabled={exporting} />
              {m.gantt_export_show_bar_titles()}
            </label>
          </div>
        </div>

        <div
          class={`rounded-lg border p-3 text-xs ${large ? "border-warning/30 bg-warning/10 text-warning" : "bg-muted/20 text-muted-foreground"}`}
          role="status"
        >
          {#if pages.length === 0}
            {m.gantt_export_empty()}
          {:else if format === "pdf"}
            {m.ui_vector_pdf_scalable_text_and_graphics()} ·
            {m.export_page_count({ count: pages.length })}
          {:else if png_size}
            {formatNumber(png_size.width)} × {formatNumber(png_size.height)} px
          {/if}
          {#if large}
            <p class="mt-1">
              {large_warning}
            </p>
          {/if}
        </div>

        <div class="min-w-0" bind:clientWidth={preview_width}>
          {#if pages.length > 0}
            <p class="mb-2 text-sm font-medium">{m.common_preview()}</p>
            <canvas
              bind:this={preview_canvas}
              class="rounded-md ring-1 ring-border"
              aria-label={m.ui_export_preview()}
            ></canvas>
          {/if}
        </div>
      </div>
    </ScrollArea>

    <Dialog.Footer class="shrink-0 border-t bg-background px-6 py-4">
      <Dialog.Close>
        {#snippet child({ props })}
          <Button {...props} variant="outline" disabled={exporting}>
            {m.common_cancel()}
          </Button>
        {/snippet}
      </Dialog.Close>
      <Button
        disabled={exporting || pages.length === 0}
        onclick={() => void export_gantt()}
      >
        {#if exporting}
          <LoaderCircleIcon class="animate-spin" />
        {:else}
          <DownloadIcon />
        {/if}
        {exporting
          ? m.ui_rendering()
          : m.export_action({ format: format.toUpperCase() })}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<LargeExportDialog
  bind:open={large_confirm_open}
  description={large_warning}
  onConfirm={() => void export_gantt(true)}
/>
