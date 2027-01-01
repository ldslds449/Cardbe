import * as m from "#lib/paraglide/messages.js";
import { getLocale, formatNumber } from "#lib/i18n/index.js";
import { join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { exists, writeFile } from "@tauri-apps/plugin-fs";
import {
  layout_calendar_weeks,
  type CalendarDay,
  type CalendarTask,
} from "./calendar";
import {
  day_number,
  is_date_only,
  task_date_range,
} from "../../utils/task-date-range";

import type { PDFPage } from "pdf-lib";
import {
  add_png_dpi_metadata,
  canvas_blob,
  canvas_png_blob,
  create_pdf_document,
  draw_pdf_text,
  is_large_image,
  export_accent as calendar_export_accent,
  fit_pdf_text,
  fit_text,
  load_pdf_outline_font,
  LOGICAL_DPI,
  mix_colors,
  next_frame,
  normalized_dpi,
  PALETTES,
  pdf_color,
  pdf_safe_text,
  pdf_text_width,
  rounded_rect,
  safe_filename_stem,
  save_export,
  wrap_export_text as wrap_calendar_text,
  wrap_text,
  type ExportFormat as CalendarExportFormat,
  type ExportTheme as CalendarExportTheme,
  type PdfFonts as CalendarPdfFonts,
  type PdfOutlineFont as CalendarPdfOutlineFont,
} from "../../utils/export-render";

export { fontkit_path_to_flipped_svg } from "../../utils/export-render";
export {
  add_png_dpi_metadata,
  calendar_export_accent,
  PALETTES,
  wrap_calendar_text,
  type CalendarExportFormat,
  type CalendarExportTheme,
};

export type CalendarPngLayout = "combined" | "separate";
export type CalendarPdfPaper = "fit" | "a4" | "a3";
export type CalendarPdfPagination = "single" | "weeks";

export interface CalendarExportOptions {
  theme: CalendarExportTheme;
  dpi: number;
  show_title: boolean;
  show_details: boolean;
  pdf_paper: CalendarPdfPaper;
  pdf_pagination: CalendarPdfPagination;
  png_layout: CalendarPngLayout;
}

export interface CalendarExportEstimate {
  width: number;
  height: number;
  megapixels: number;
  memory_mb: number;
  page_count: number;
  /** Exports after a warning. */
  large: boolean;
}

export interface CalendarExportPeriod {
  label: string;
  days: CalendarDay[];
}

const CELL_WIDTH = 252;
const PAGE_PADDING = 48;
const WEEKDAY_HEIGHT = 44;
const DAY_HEADER_HEIGHT = 48;
const TASK_GAP = 7;
const BAR_HEIGHT = 28;
const BAR_MARGIN = 10;
const MIN_ROW_HEIGHT = 190;
const PDF_MARGIN = 24;

export const DEFAULT_CALENDAR_EXPORT_OPTIONS: CalendarExportOptions = {
  theme: "light",
  dpi: 150,
  show_title: true,
  show_details: true,
  pdf_paper: "fit",
  pdf_pagination: "single",
  png_layout: "combined",
};

interface TaskLayout {
  entry: CalendarTask;
  title_lines: string[];
  height: number;
}

/** One week's piece of a multi-day task. */
export interface CalendarExportBar {
  entry: CalendarTask;
  lane: number;
  /** Zero-based weekday column. */
  column: number;
  length: number;
  continues_before: boolean;
  continues_after: boolean;
}

export interface CalendarExportWeek {
  bars: CalendarExportBar[];
  /** Per weekday, the lanes kept free above its cards. */
  lanes: number[];
  /** Per weekday, the single-day entries drawn as cards. */
  cards: CalendarTask[][];
  /** Per weekday, every entry shown on it. */
  counts: number[];
}

interface MeasuredCalendar {
  title_lines: string[];
  weeks: CalendarExportWeek[];
  layouts: Map<CalendarTask, TaskLayout>;
  row_heights: number[];
  logical_width: number;
  logical_height: number;
  grid_top: number;
}

interface CalendarCanvasResult {
  canvas: HTMLCanvasElement;
  pixel_width: number;
  pixel_height: number;
  dpi: number;
}

export function calendar_entry_key(
  day: CalendarDay,
  entry: CalendarTask,
): string {
  return [
    day.key,
    entry.task.id,
    entry.task.due_time?.getTime() ?? 0,
    entry.archived ? "archived" : "active",
    entry.preview ? "preview" : "actual",
  ].join(":");
}

export function selected_calendar_days(
  days: CalendarDay[],
  selected_entry_keys: Iterable<string>,
): CalendarDay[] {
  const selected = new Set(selected_entry_keys);
  return days.map((day) => ({
    ...day,
    tasks: day.tasks.filter((entry) =>
      selected.has(calendar_entry_key(day, entry)),
    ),
  }));
}

function has_time(date: Date, at_midnight: boolean | undefined): boolean {
  return !is_date_only(date, at_midnight);
}

function is_span(entry: CalendarTask): boolean {
  return entry.range.kind === "span";
}

function task_title(entry: CalendarTask): string {
  const title = entry.task.title || m.task_untitled();
  if (is_span(entry)) {
    // A single time would be ambiguous on a bar covering several days.
    return title.replace(/\s+/g, " ");
  }
  const starts = entry.range.kind === "start";
  const date = starts ? entry.task.start_time : entry.task.due_time;
  const at_midnight = starts
    ? entry.task.start_at_midnight
    : entry.task.due_at_midnight;
  const time =
    date && has_time(date, at_midnight)
      ? `${date.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit", hour12: false })}  `
      : "";
  return `${time}${title}`;
}

function task_details(entry: CalendarTask, separator: string): string {
  return [
    // Archived entries only have a placeholder column.
    entry.archived ? "" : entry.column.name,
    entry.archived
      ? m.explorer_archived()
      : entry.preview
        ? m.calendar_recurring_preview()
        : entry.range.kind === "start"
          ? m.calendar_starts()
          : "",
  ]
    .filter(Boolean)
    .join(separator);
}

/** Places multi-day tasks like the calendar view, split at week boundaries. */
export function layout_export_weeks(days: CalendarDay[]): CalendarExportWeek[] {
  const spans = days.flatMap((day) => day.tasks.filter(is_span));
  return layout_calendar_weeks(days, spans, Number.POSITIVE_INFINITY).map(
    (week) => {
      const first_day = day_number(week.days[0].date);
      const lanes = week.days.map(() => 0);
      const covering = week.days.map(() => 0);
      const bars = week.segments.map((segment): CalendarExportBar => {
        const { entry, lane, column, length } = segment;
        for (let index = column; index < column + length; index += 1) {
          lanes[index] = Math.max(lanes[index], lane + 1);
          covering[index] += 1;
        }
        // The task's own dates, since its range may be clipped to the month.
        const range = task_date_range(entry.task) ?? entry.range;
        return {
          entry,
          lane,
          column,
          length,
          continues_before: range.start_day < first_day + column,
          continues_after: range.end_day > first_day + column + length - 1,
        };
      });
      const cards = week.days.map((day) =>
        day.tasks.filter((entry) => !is_span(entry)),
      );
      return {
        bars,
        lanes,
        cards,
        counts: cards.map((entries, index) => entries.length + covering[index]),
      };
    },
  );
}

/** Bars reach the cell edge on a side where the task continues. */
function bar_geometry(bar: CalendarExportBar) {
  const left =
    PAGE_PADDING +
    bar.column * CELL_WIDTH +
    (bar.continues_before ? 0 : BAR_MARGIN);
  const right =
    PAGE_PADDING +
    (bar.column + bar.length) * CELL_WIDTH -
    (bar.continues_after ? 0 : BAR_MARGIN);
  return {
    left,
    width: right - left,
    top: DAY_HEADER_HEIGHT + bar.lane * (BAR_HEIGHT + TASK_GAP),
  };
}

function bar_colors(entry: CalendarTask, theme: CalendarExportTheme) {
  const palette = PALETTES[theme];
  if (entry.archived || entry.preview) {
    return {
      fill: entry.preview ? palette.preview_card : palette.subdued_card,
      stroke: palette.secondary_text,
      text: entry.archived ? palette.secondary_text : palette.text,
      dash: entry.preview ? [7, 5] : [2, 4],
    };
  }
  const accent = calendar_export_accent(entry.task.color, theme);
  return {
    fill: mix_colors(accent, palette.card, 0.3),
    stroke: mix_colors(accent, palette.border, 0.75),
    text: palette.text,
    dash: undefined,
  };
}

function bar_label(entry: CalendarTask, separator: string): string {
  return [task_title(entry), task_details(entry, separator)]
    .filter(Boolean)
    .join(separator);
}

function build_task_layouts(
  context: CanvasRenderingContext2D,
  days: CalendarDay[],
): Map<CalendarTask, TaskLayout> {
  const layouts = new Map<CalendarTask, TaskLayout>();
  context.font = "600 14px system-ui, sans-serif";
  for (const day of days) {
    for (const entry of day.tasks) {
      const title_lines = wrap_text(
        context,
        task_title(entry),
        CELL_WIDTH - 47,
      );
      layouts.set(entry, {
        entry,
        title_lines,
        height: title_lines.length * 18 + 30,
      });
    }
  }
  return layouts;
}

function measure_grid(
  days: CalendarDay[],
  layouts: Map<CalendarTask, TaskLayout>,
  title_lines: string[],
  options: Pick<CalendarExportOptions, "show_title" | "show_details">,
): MeasuredCalendar {
  const grid_width = CELL_WIDTH * 7;
  const weeks = layout_export_weeks(days);
  const row_count = Math.max(1, Math.ceil(days.length / 7));
  const row_heights = Array.from({ length: row_count }, (_, row) => {
    const week = weeks[row];
    const tallest_day = Math.max(
      0,
      ...(week?.cards ?? []).map((entries, index) =>
        entries.reduce(
          (height, entry) =>
            height + (layouts.get(entry)?.height ?? 48) + TASK_GAP,
          week.lanes[index] * (BAR_HEIGHT + TASK_GAP),
        ),
      ),
    );
    return Math.max(MIN_ROW_HEIGHT, DAY_HEADER_HEIGHT + 18 + tallest_day);
  });
  let grid_top = PAGE_PADDING;
  if (title_lines.length > 0) {
    grid_top += title_lines.length * 44;
  }
  if (options.show_details) {
    grid_top += 36;
  }
  if (title_lines.length > 0 || options.show_details) {
    grid_top += 18;
  }
  const logical_width = grid_width + PAGE_PADDING * 2;
  const logical_height =
    grid_top +
    WEEKDAY_HEIGHT +
    row_heights.reduce((sum, value) => sum + value, 0) +
    PAGE_PADDING;
  return {
    title_lines,
    weeks,
    layouts,
    row_heights,
    logical_width,
    logical_height,
    grid_top,
  };
}

function measure_calendar(
  context: CanvasRenderingContext2D,
  days: CalendarDay[],
  title: string,
  options: Pick<CalendarExportOptions, "show_title" | "show_details">,
): MeasuredCalendar {
  const grid_width = CELL_WIDTH * 7;
  context.font = "700 36px system-ui, sans-serif";
  const title_lines = options.show_title
    ? wrap_text(context, title.trim() || m.workspace_calendar(), grid_width)
    : [];
  const layouts = build_task_layouts(context, days);
  return measure_grid(days, layouts, title_lines, options);
}

function measure_for_export(
  days: CalendarDay[],
  title: string,
  options: CalendarExportOptions,
): MeasuredCalendar {
  const measurement_canvas = document.createElement("canvas");
  const context = measurement_canvas.getContext("2d");
  if (!context) {
    throw new Error(m.export_canvas_error());
  }
  return measure_calendar(context, days, title, options);
}

function pixel_size(measured: MeasuredCalendar, dpi: number) {
  const scale = normalized_dpi(dpi) / LOGICAL_DPI;
  return {
    width: Math.ceil(measured.logical_width * scale),
    height: Math.ceil(measured.logical_height * scale),
  };
}

export function estimate_calendar_export(
  periods: CalendarExportPeriod[],
  title: string,
  format: CalendarExportFormat,
  options: CalendarExportOptions,
): CalendarExportEstimate {
  const prepared = prepare_calendar_pages(periods, title, format, options);
  if (format === "pdf") {
    return vector_pdf_estimate(prepared.length);
  }
  const sizes = prepared.map((page) =>
    pixel_size(
      measure_for_export(page.days, page.title, page.options),
      options.dpi,
    ),
  );
  return summarize_export_sizes(
    sizes,
    prepared.length,
    format,
    options.png_layout,
  );
}

export async function estimate_calendar_export_async(
  periods: CalendarExportPeriod[],
  title: string,
  format: CalendarExportFormat,
  options: CalendarExportOptions,
): Promise<CalendarExportEstimate> {
  const prepared = prepare_calendar_pages(periods, title, format, options);
  if (format === "pdf") {
    return vector_pdf_estimate(prepared.length);
  }
  const sizes: Array<{ width: number; height: number }> = [];
  for (const page of prepared) {
    await next_frame();
    sizes.push(
      pixel_size(
        measure_for_export(page.days, page.title, page.options),
        options.dpi,
      ),
    );
  }
  return summarize_export_sizes(
    sizes,
    prepared.length,
    format,
    options.png_layout,
  );
}

function vector_pdf_estimate(page_count: number): CalendarExportEstimate {
  return {
    width: 0,
    height: 0,
    megapixels: 0,
    memory_mb: 0,
    page_count,
    large: false,
  };
}

function summarize_export_sizes(
  sizes: Array<{ width: number; height: number }>,
  prepared_page_count: number,
  format: CalendarExportFormat,
  png_layout: CalendarPngLayout,
): CalendarExportEstimate {
  const largest = sizes.reduce(
    (result, size) =>
      size.width * size.height > result.width * result.height ? size : result,
    { width: 0, height: 0 },
  );
  const separate_png = format === "png" && png_layout === "separate";
  const png_height =
    format === "png" && !separate_png
      ? sizes.reduce((sum, size) => sum + size.height, 0)
      : largest.height;
  const png_width =
    format === "png" && !separate_png
      ? Math.max(0, ...sizes.map((size) => size.width))
      : largest.width;
  return {
    width: png_width,
    height: png_height,
    megapixels: (png_width * png_height) / 1_000_000,
    memory_mb: (png_width * png_height * 4) / 1_048_576,
    page_count: format === "pdf" || separate_png ? prepared_page_count : 1,
    large:
      format === "png"
        ? separate_png
          ? sizes.some((size) => is_large_image(size.width, size.height))
          : is_large_image(png_width, png_height)
        : sizes.some((size) => is_large_image(size.width, size.height)),
  };
}

export interface PreparedCalendarPage {
  title: string;
  days: CalendarDay[];
  options: CalendarExportOptions;
}

/** One week on its own page, including bars that started in earlier weeks. */
function page_week_days(days: CalendarDay[], start: number): CalendarDay[] {
  const week = days.slice(start, start + 7);
  const first_day = day_number(week[0].date);
  const carried = days
    .slice(0, start)
    .flatMap((day) =>
      day.tasks.filter(
        (entry) => is_span(entry) && entry.range.end_day >= first_day,
      ),
    );
  return carried.length > 0
    ? [{ ...week[0], tasks: [...carried, ...week[0].tasks] }, ...week.slice(1)]
    : week;
}

export function prepare_calendar_pages(
  periods: CalendarExportPeriod[],
  title: string,
  format: CalendarExportFormat,
  options: CalendarExportOptions,
): PreparedCalendarPage[] {
  return periods.flatMap((period) => {
    const days = period.days;
    const page_title =
      periods.length > 1
        ? [options.show_title ? title.trim() : "", period.label]
            .filter(Boolean)
            .join("\n")
        : title;
    if (
      format === "pdf" &&
      options.pdf_pagination === "weeks" &&
      days.length > 7
    ) {
      return Array.from({ length: Math.ceil(days.length / 7) }, (_, index) => ({
        title: page_title,
        days: page_week_days(days, index * 7),
        options,
      }));
    }
    return [{ title: page_title, days, options }];
  });
}

/** Weekday names in the order of the exported weeks. */
function localized_weekdays(days: CalendarDay[]): string[] {
  const first = days[0]?.date ?? new Date(2024, 0, 7);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(first);
    date.setDate(first.getDate() + index);
    return date.toLocaleDateString(getLocale(), { weekday: "short" });
  });
}

async function render_calendar_canvas(
  days: CalendarDay[],
  title: string,
  options: CalendarExportOptions,
): Promise<CalendarCanvasResult> {
  const dpi = normalized_dpi(options.dpi);
  const scale = dpi / LOGICAL_DPI;
  const measured = measure_for_export(days, title, options);
  const { width: pixel_width, height: pixel_height } = pixel_size(
    measured,
    dpi,
  );

  await next_frame();
  const canvas = document.createElement("canvas");
  canvas.width = pixel_width;
  canvas.height = pixel_height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error(m.export_canvas_error());
  }
  context.scale(scale, scale);
  const palette = PALETTES[options.theme];
  const weekdays = localized_weekdays(days);

  context.fillStyle = palette.page;
  context.fillRect(0, 0, measured.logical_width, measured.logical_height);
  if (measured.title_lines.length > 0) {
    context.fillStyle = palette.text;
    context.font = "700 36px system-ui, sans-serif";
    measured.title_lines.forEach((line, index) =>
      context.fillText(line, PAGE_PADDING, PAGE_PADDING + 34 + index * 44),
    );
  }
  if (options.show_details) {
    const entry_count = days.reduce(
      (count, day) => count + day.tasks.length,
      0,
    );
    context.fillStyle = palette.secondary_text;
    context.font = "16px system-ui, sans-serif";
    context.fillText(
      m.export_entries_date({
        count: entry_count,
        date: new Date().toLocaleString(getLocale()),
      }),
      PAGE_PADDING,
      PAGE_PADDING + measured.title_lines.length * 44 + 24,
    );
  }

  const grid_width = CELL_WIDTH * 7;
  context.fillStyle = palette.weekday;
  context.fillRect(PAGE_PADDING, measured.grid_top, grid_width, WEEKDAY_HEIGHT);
  context.fillStyle = palette.weekday_text;
  context.font = "700 13px system-ui, sans-serif";
  context.textAlign = "center";
  for (let index = 0; index < 7; index++) {
    context.fillText(
      weekdays[index],
      PAGE_PADDING + index * CELL_WIDTH + CELL_WIDTH / 2,
      measured.grid_top + 28,
    );
  }
  context.textAlign = "left";

  let row_top = measured.grid_top + WEEKDAY_HEIGHT;
  for (let row = 0; row < measured.row_heights.length; row++) {
    for (let column = 0; column < 7; column++) {
      const day = days[row * 7 + column];
      if (!day) {
        continue;
      }
      const x = PAGE_PADDING + column * CELL_WIDTH;
      context.fillStyle = day.in_current_month
        ? palette.day
        : palette.outside_day;
      context.fillRect(x, row_top, CELL_WIDTH, measured.row_heights[row]);
      context.strokeStyle = palette.border;
      context.lineWidth = 1;
      context.strokeRect(
        x + 0.5,
        row_top + 0.5,
        CELL_WIDTH - 1,
        measured.row_heights[row] - 1,
      );

      if (day.is_today) {
        context.fillStyle = palette.today;
        rounded_rect(context, x + 12, row_top + 10, 34, 34, 17);
        context.fill();
        context.fillStyle = palette.today_text;
      } else {
        context.fillStyle = day.in_current_month
          ? palette.text
          : palette.outside_text;
      }
      context.font = "700 16px system-ui, sans-serif";
      context.textAlign = "center";
      context.fillText(String(day.date.getDate()), x + 29, row_top + 33);
      context.textAlign = "left";
      const count = measured.weeks[row].counts[column];
      if (count > 0) {
        context.fillStyle = palette.secondary_text;
        context.font = "12px system-ui, sans-serif";
        context.textAlign = "right";
        context.fillText(
          formatNumber(count),
          x + CELL_WIDTH - 13,
          row_top + 31,
        );
        context.textAlign = "left";
      }

      let task_top =
        row_top +
        DAY_HEADER_HEIGHT +
        measured.weeks[row].lanes[column] * (BAR_HEIGHT + TASK_GAP);
      for (const entry of measured.weeks[row].cards[column]) {
        const layout = measured.layouts.get(entry);
        if (!layout) {
          continue;
        }
        const card_x = x + 10;
        const card_width = CELL_WIDTH - 20;
        context.save();
        context.fillStyle = entry.preview
          ? palette.preview_card
          : entry.archived
            ? palette.subdued_card
            : palette.card;
        context.strokeStyle =
          entry.archived || entry.preview
            ? palette.secondary_text
            : palette.border;
        context.lineWidth = entry.archived || entry.preview ? 1 : 2;
        context.setLineDash(
          entry.preview ? [7, 5] : entry.archived ? [2, 4] : [],
        );
        rounded_rect(context, card_x, task_top, card_width, layout.height, 7);
        context.fill();
        context.stroke();
        context.setLineDash([]);
        context.fillStyle =
          entry.archived || entry.preview
            ? "#94a3b8"
            : calendar_export_accent(entry.task.color, options.theme);
        rounded_rect(
          context,
          card_x + 6,
          task_top + 7,
          4,
          layout.height - 14,
          2,
        );
        context.fill();

        const text_x = card_x + 17;
        context.fillStyle = entry.archived
          ? palette.secondary_text
          : palette.text;
        context.font = `${entry.archived || entry.preview ? "500" : "600"} 14px system-ui, sans-serif`;
        layout.title_lines.forEach((line, index) =>
          context.fillText(line, text_x, task_top + 18 + index * 18),
        );
        context.fillStyle = palette.secondary_text;
        context.font = "12px system-ui, sans-serif";
        context.fillText(
          fit_text(context, task_details(entry, " · "), card_width - 27),
          text_x,
          task_top + layout.title_lines.length * 18 + 22,
        );
        context.restore();
        task_top += layout.height + TASK_GAP;
      }
    }
    for (const bar of measured.weeks[row]?.bars ?? []) {
      const { left, width, top } = bar_geometry(bar);
      const colors = bar_colors(bar.entry, options.theme);
      context.save();
      context.fillStyle = colors.fill;
      context.strokeStyle = colors.stroke;
      context.lineWidth = 1;
      context.setLineDash(colors.dash ?? []);
      rounded_rect(
        context,
        left,
        row_top + top,
        width,
        BAR_HEIGHT,
        bar.continues_before || bar.continues_after ? 0 : 6,
      );
      context.fill();
      context.stroke();
      context.fillStyle = colors.text;
      context.font = "600 14px system-ui, sans-serif";
      context.fillText(
        fit_text(context, bar_label(bar.entry, " · "), width - 20),
        left + 10,
        row_top + top + 19,
      );
      context.restore();
    }
    row_top += measured.row_heights[row];
    await next_frame();
  }
  return { canvas, pixel_width, pixel_height, dpi };
}

function measure_pdf_calendar(
  fonts: CalendarPdfFonts,
  days: CalendarDay[],
  title: string,
  options: Pick<CalendarExportOptions, "show_title" | "show_details">,
): MeasuredCalendar {
  const grid_width = CELL_WIDTH * 7;
  const title_lines = options.show_title
    ? wrap_calendar_text(
        pdf_safe_text(fonts, title.trim() || m.workspace_calendar()),
        grid_width,
        (value) => pdf_text_width(fonts, value, 36),
      )
    : [];
  const layouts = new Map<CalendarTask, TaskLayout>();
  for (const day of days) {
    for (const entry of day.tasks) {
      const safe_title = pdf_safe_text(fonts, task_title(entry));
      const title_lines = wrap_calendar_text(
        safe_title,
        CELL_WIDTH - 47,
        (value) => pdf_text_width(fonts, value, 14),
      );
      layouts.set(entry, {
        entry,
        title_lines,
        height: title_lines.length * 18 + 30,
      });
    }
  }
  return measure_grid(days, layouts, title_lines, options);
}

function vector_page_geometry(
  measured: MeasuredCalendar,
  paper: CalendarPdfPaper,
) {
  const content_width = measured.logical_width * 0.75;
  const content_height = measured.logical_height * 0.75;
  const target =
    paper === "a4"
      ? { width: 841.89, height: 595.28, margin: PDF_MARGIN }
      : paper === "a3"
        ? { width: 1190.55, height: 841.89, margin: PDF_MARGIN }
        : { width: content_width, height: content_height, margin: 0 };
  const scale = Math.min(
    (target.width - target.margin * 2) / measured.logical_width,
    (target.height - target.margin * 2) / measured.logical_height,
  );
  return {
    ...target,
    scale,
    offset_x: (target.width - measured.logical_width * scale) / 2,
    offset_top: (target.height - measured.logical_height * scale) / 2,
  };
}

function draw_vector_calendar_page(
  page: PDFPage,
  fonts: CalendarPdfFonts,
  days: CalendarDay[],
  title: string,
  options: CalendarExportOptions,
  paper: CalendarPdfPaper,
) {
  const measured = measure_pdf_calendar(fonts, days, title, options);
  const geometry = vector_page_geometry(measured, paper);
  page.setSize(geometry.width, geometry.height);
  const palette = PALETTES[options.theme];
  const scale = geometry.scale;
  const x = (logical: number) => geometry.offset_x + logical * scale;
  const baseline_y = (logical: number) =>
    geometry.height - geometry.offset_top - logical * scale;
  const rect_y = (top: number, height: number) =>
    geometry.height - geometry.offset_top - (top + height) * scale;
  const draw_text = (
    value: string,
    left: number,
    baseline: number,
    size: number,
    color: string,
  ) =>
    draw_pdf_text(
      page,
      fonts,
      value,
      x(left),
      baseline_y(baseline),
      size * scale,
      color,
    );

  page.drawRectangle({
    x: 0,
    y: 0,
    width: geometry.width,
    height: geometry.height,
    color: pdf_color(palette.page),
  });
  measured.title_lines.forEach((line, index) =>
    draw_text(
      line,
      PAGE_PADDING,
      PAGE_PADDING + 34 + index * 44,
      36,
      palette.text,
    ),
  );
  if (options.show_details) {
    const entry_count = days.reduce(
      (count, day) => count + day.tasks.length,
      0,
    );
    draw_text(
      m.export_entries_date({
        count: entry_count,
        date: new Date().toLocaleString(getLocale()),
      }),
      PAGE_PADDING,
      PAGE_PADDING + measured.title_lines.length * 44 + 24,
      16,
      palette.secondary_text,
    );
  }

  const grid_width = CELL_WIDTH * 7;
  page.drawRectangle({
    x: x(PAGE_PADDING),
    y: rect_y(measured.grid_top, WEEKDAY_HEIGHT),
    width: grid_width * scale,
    height: WEEKDAY_HEIGHT * scale,
    color: pdf_color(palette.weekday),
  });
  localized_weekdays(days).forEach((weekday, index) => {
    const safe = pdf_safe_text(fonts, weekday);
    const width = pdf_text_width(fonts, safe, 13);
    draw_text(
      safe,
      PAGE_PADDING + index * CELL_WIDTH + (CELL_WIDTH - width) / 2,
      measured.grid_top + 28,
      13,
      palette.weekday_text,
    );
  });

  let row_top = measured.grid_top + WEEKDAY_HEIGHT;
  for (let row = 0; row < measured.row_heights.length; row += 1) {
    const row_height = measured.row_heights[row];
    for (let column = 0; column < 7; column += 1) {
      const day = days[row * 7 + column];
      if (!day) {
        continue;
      }
      const cell_x = PAGE_PADDING + column * CELL_WIDTH;
      page.drawRectangle({
        x: x(cell_x),
        y: rect_y(row_top, row_height),
        width: CELL_WIDTH * scale,
        height: row_height * scale,
        color: pdf_color(
          day.in_current_month ? palette.day : palette.outside_day,
        ),
        borderColor: pdf_color(palette.border),
        borderWidth: Math.max(0.5, scale),
      });

      const day_label = String(day.date.getDate());
      const day_width = pdf_text_width(fonts, day_label, 16);
      if (day.is_today) {
        page.drawCircle({
          x: x(cell_x + 29),
          y: baseline_y(row_top + 27),
          size: 17 * scale,
          color: pdf_color(palette.today),
        });
      }
      draw_text(
        day_label,
        cell_x + 29 - day_width / 2,
        row_top + 33,
        16,
        day.is_today
          ? palette.today_text
          : day.in_current_month
            ? palette.text
            : palette.outside_text,
      );
      const entry_count = measured.weeks[row].counts[column];
      if (entry_count > 0) {
        const count = formatNumber(entry_count);
        const count_width = pdf_text_width(fonts, count, 12);
        draw_text(
          count,
          cell_x + CELL_WIDTH - 13 - count_width,
          row_top + 31,
          12,
          palette.secondary_text,
        );
      }

      let task_top =
        row_top +
        DAY_HEADER_HEIGHT +
        measured.weeks[row].lanes[column] * (BAR_HEIGHT + TASK_GAP);
      for (const entry of measured.weeks[row].cards[column]) {
        const layout = measured.layouts.get(entry);
        if (!layout) {
          continue;
        }
        const card_x = cell_x + 10;
        const card_width = CELL_WIDTH - 20;
        page.drawRectangle({
          x: x(card_x),
          y: rect_y(task_top, layout.height),
          width: card_width * scale,
          height: layout.height * scale,
          color: pdf_color(
            entry.preview
              ? palette.preview_card
              : entry.archived
                ? palette.subdued_card
                : palette.card,
          ),
          borderColor: pdf_color(
            entry.archived || entry.preview
              ? palette.secondary_text
              : palette.border,
          ),
          borderWidth: (entry.archived || entry.preview ? 1 : 2) * scale,
          borderDashArray: entry.preview
            ? [7 * scale, 5 * scale]
            : entry.archived
              ? [2 * scale, 4 * scale]
              : undefined,
        });
        page.drawRectangle({
          x: x(card_x + 6),
          y: rect_y(task_top + 7, layout.height - 14),
          width: 4 * scale,
          height: (layout.height - 14) * scale,
          color: pdf_color(
            entry.archived || entry.preview
              ? "#94a3b8"
              : calendar_export_accent(entry.task.color, options.theme),
          ),
        });

        const text_x = card_x + 17;
        layout.title_lines.forEach((line, index) =>
          draw_text(
            line,
            text_x,
            task_top + 18 + index * 18,
            14,
            entry.archived ? palette.secondary_text : palette.text,
          ),
        );
        draw_text(
          fit_pdf_text(fonts, task_details(entry, " - "), 12, card_width - 27),
          text_x,
          task_top + layout.title_lines.length * 18 + 22,
          12,
          palette.secondary_text,
        );
        task_top += layout.height + TASK_GAP;
      }
    }
    for (const bar of measured.weeks[row]?.bars ?? []) {
      const { left, width, top } = bar_geometry(bar);
      const colors = bar_colors(bar.entry, options.theme);
      page.drawRectangle({
        x: x(left),
        y: rect_y(row_top + top, BAR_HEIGHT),
        width: width * scale,
        height: BAR_HEIGHT * scale,
        color: pdf_color(colors.fill),
        borderColor: pdf_color(colors.stroke),
        borderWidth: scale,
        borderDashArray: colors.dash?.map((value) => value * scale),
      });
      draw_text(
        fit_pdf_text(fonts, bar_label(bar.entry, " - "), 14, width - 20),
        left + 10,
        row_top + top + 19,
        14,
        colors.text,
      );
    }
    row_top += row_height;
  }
}

export async function build_vector_calendar_pdf(
  pages: PreparedCalendarPage[],
  paper: CalendarPdfPaper,
  outline_font?: CalendarPdfOutlineFont,
): Promise<Uint8Array> {
  if (pages.length === 0) {
    throw new Error(m.export_pdf_page_error());
  }
  const { document, fonts } = await create_pdf_document(
    m.export_document_title(),
    outline_font,
  );
  for (const prepared of pages) {
    const page = document.addPage();
    draw_vector_calendar_page(
      page,
      fonts,
      prepared.days,
      prepared.title,
      prepared.options,
      paper,
    );
    await next_frame();
  }
  return document.save({ useObjectStreams: false });
}

function calendar_pdf_texts(pages: PreparedCalendarPage[]): string[] {
  return pages.flatMap((page) => [
    page.title,
    ...page.days.flatMap((day) =>
      day.tasks.flatMap((entry) => [
        task_title(entry),
        task_details(entry, " - "),
      ]),
    ),
  ]);
}

export async function render_calendar_export(
  periods: CalendarExportPeriod[],
  title: string,
  format: CalendarExportFormat,
  options: CalendarExportOptions,
): Promise<Blob> {
  const prepared = prepare_calendar_pages(periods, title, format, options);
  if (prepared.length === 0) {
    throw new Error(m.export_select_month());
  }
  if (format === "pdf") {
    const outline_font = await load_pdf_outline_font(
      calendar_pdf_texts(prepared),
    );
    const pdf = await build_vector_calendar_pdf(
      prepared,
      options.pdf_paper,
      outline_font,
    );
    return new Blob([pdf as Uint8Array<ArrayBuffer>], {
      type: "application/pdf",
    });
  }

  const estimate = estimate_calendar_export(periods, title, format, {
    ...options,
    png_layout: "combined",
  });
  const output = document.createElement("canvas");
  output.width = estimate.width;
  output.height = estimate.height;
  const output_context = output.getContext("2d");
  if (!output_context) {
    throw new Error(m.export_canvas_error());
  }
  output_context.fillStyle = PALETTES[options.theme].page;
  output_context.fillRect(0, 0, output.width, output.height);
  let y = 0;
  for (const page of prepared) {
    const rendered = await render_calendar_canvas(
      page.days,
      page.title,
      page.options,
    );
    output_context.drawImage(rendered.canvas, 0, y);
    y += rendered.pixel_height;
    rendered.canvas.width = 1;
    rendered.canvas.height = 1;
    await next_frame();
  }
  return canvas_png_blob(output, options.dpi);
}

async function available_png_path(
  directory: string,
  stem: string,
): Promise<string> {
  for (let copy = 1; copy <= 999; copy += 1) {
    const suffix = copy === 1 ? "" : ` (${copy})`;
    const file_path = await join(directory, `${stem}${suffix}.png`);
    if (!(await exists(file_path))) {
      return file_path;
    }
  }
  throw new Error(m.export_filename_error());
}

export async function save_split_calendar_png_export(
  periods: CalendarExportPeriod[],
  title: string,
  options: CalendarExportOptions,
  on_progress?: (completed: number, total: number) => void,
): Promise<number | null> {
  const directory = await open({
    directory: true,
    multiple: false,
    recursive: false,
    title: m.export_choose_folder(),
  });
  if (!directory) {
    return null;
  }

  const pages = prepare_calendar_pages(periods, title, "png", options);
  if (pages.length === 0) {
    throw new Error(m.export_select_month());
  }
  const number_width = String(pages.length).length;
  on_progress?.(0, pages.length);

  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    const rendered = await render_calendar_canvas(
      page.days,
      page.title,
      page.options,
    );
    const png = new Uint8Array(
      await (await canvas_blob(rendered.canvas, "image/png")).arrayBuffer(),
    );
    rendered.canvas.width = 1;
    rendered.canvas.height = 1;
    const label = safe_filename_stem(
      periods[index]?.label ??
        m.export_month_label({ month: formatNumber(index + 1) }),
      "calendar",
    );
    const order = String(index + 1).padStart(number_width, "0");
    const file_path = await available_png_path(
      directory,
      `${order} - ${label}`,
    );
    await writeFile(
      file_path,
      add_png_dpi_metadata(png, normalized_dpi(options.dpi)),
      { createNew: true },
    );
    on_progress?.(index + 1, pages.length);
    await next_frame();
  }
  return pages.length;
}

export function save_calendar_export(
  blob: Blob,
  filename: string,
  format: CalendarExportFormat,
): Promise<boolean> {
  return save_export(blob, filename, format, "calendar");
}
