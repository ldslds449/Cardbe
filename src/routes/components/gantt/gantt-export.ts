import { formatDate, formatNumber } from "#lib/i18n/index.js";
import * as m from "#lib/paraglide/messages.js";
import {
  canvas_png_blob,
  create_pdf_document,
  draw_pdf_text,
  is_large_image,
  export_accent,
  fit_pdf_text,
  load_pdf_outline_font,
  LOGICAL_DPI,
  mix_colors,
  next_frame,
  normalized_dpi,
  PALETTES,
  pdf_color,
  wrap_export_text,
  type ExportFormat,
  type ExportTheme,
  type PdfOutlineFont,
} from "../../utils/export-render";
import { is_preset_color, task_color_presets } from "../../utils/task-color";
import {
  date_from_day_number,
  day_number,
  ranges_intersect,
  task_dates,
  type WeekStart,
} from "../../utils/task-date-range";
import {
  GANTT_SCALES,
  gantt_header_cells,
  type GanttRow,
  type GanttScale,
  type GanttTimeline,
} from "./gantt";
import {
  gantt_group_name,
  gantt_lower_label,
  gantt_range_label,
  gantt_status_label,
  gantt_upper_label,
} from "./gantt-labels";

export type GanttExportPaper = "fit" | "a4" | "a3";

export interface GanttExportOptions {
  format: ExportFormat;
  theme: ExportTheme;
  scale: GanttScale;
  dpi: number;
  paper: GanttExportPaper;
  show_title: boolean;
  /** The range, task count, export date and page number. */
  show_details: boolean;
  /** Task names on the bars; the list always has them. */
  show_bar_titles: boolean;
  /** Sunday unless set. */
  week_start?: WeekStart;
}

/** Months as `year * 12 + month index`, so ranges are plain arithmetic. */
export interface GanttExportRange {
  start_month: number;
  /** Inclusive. */
  end_month: number;
}

// Keeps a mistyped year from freezing the window.
export const MAX_EXPORT_MONTHS = 600;
/** The longest range chosen without the user asking for more. */
export const DEFAULT_EXPORT_MONTHS = 60;

const PADDING = 32;
const LIST_WIDTH = 320;
const TITLE_HEIGHT = 36;
const DETAILS_HEIGHT = 32;
const HEADER_ROW_HEIGHT = 28;
const GROUP_HEIGHT = 32;
const TITLE_LINE_HEIGHT = 18;
const MAX_TITLE_LINES = 4;
const BAR_HEIGHT = 24;
const POINTS_PER_PIXEL = 0.75;
// The largest page side PDF viewers are required to support.
const LARGE_PDF_SIDE = 14_400;
// Paper pages split the timeline instead of shrinking text below this.
const MIN_PAPER_SCALE = 0.5;
const PAPER_MARGIN = 24;
const PAPERS = {
  a4: { width: 841.89, height: 595.28 },
  a3: { width: 1190.55, height: 841.89 },
};

export type ExportShape =
  | {
      kind: "rect";
      x: number;
      y: number;
      width: number;
      height: number;
      fill?: string;
      stroke?: string;
      dash?: number[];
    }
  | {
      kind: "text";
      x: number;
      /** Baseline. */
      y: number;
      value: string;
      size: number;
      bold: boolean;
      color: string;
      /** Room for the text, since PDF fonts may be wider than measured. */
      max_width: number;
    };

/** One image or PDF page, in logical (96 DPI) pixels. */
export interface GanttExportPage {
  width: number;
  height: number;
  /** Points per logical pixel and the page size in points, for PDF. */
  pdf: { width: number; height: number; scale: number; margin: number };
  background: string;
  shapes: ExportShape[];
}

export type MeasureText = (
  value: string,
  size: number,
  bold: boolean,
) => number;

export interface GanttExportInput {
  title: string;
  rows: GanttRow[];
  range: GanttExportRange;
  today: Date;
}

export function month_index(date: Date): number {
  return date.getFullYear() * 12 + date.getMonth();
}

function month_start(month: number): Date {
  return new Date(Math.floor(month / 12), month % 12, 1);
}

export function month_value(month: number): string {
  return `${String(Math.floor(month / 12)).padStart(4, "0")}-${String((month % 12) + 1).padStart(2, "0")}`;
}

export function parse_month_value(value: string): number | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : null;
}

/** Orders the range and limits its length, keeping the start. */
export function normalize_export_range(
  start_month: number,
  end_month: number,
): GanttExportRange {
  return {
    start_month,
    end_month: Math.min(
      Math.max(start_month, end_month),
      start_month + MAX_EXPORT_MONTHS - 1,
    ),
  };
}

/** The months covering every task, or the ones around today if too many. */
export function default_export_range(
  rows: GanttRow[],
  today: Date,
): GanttExportRange {
  let first = Infinity;
  let last = -Infinity;
  for (const row of rows) {
    if (row.kind === "task") {
      first = Math.min(first, row.entry.range.start_day);
      last = Math.max(last, row.entry.range.end_day);
    }
  }
  const current = month_index(today);
  if (first > last) {
    return { start_month: current, end_month: current };
  }
  const start = month_index(date_from_day_number(first));
  const end = month_index(date_from_day_number(last));
  if (end - start < DEFAULT_EXPORT_MONTHS) {
    return { start_month: start, end_month: end };
  }
  const from = Math.max(
    start,
    Math.min(current - 12, end - DEFAULT_EXPORT_MONTHS + 1),
  );
  return { start_month: from, end_month: from + DEFAULT_EXPORT_MONTHS - 1 };
}

export function export_range_label(range: GanttExportRange): string {
  const label = (month: number) =>
    formatDate(month_start(month), { year: "numeric", month: "long" });
  return range.start_month === range.end_month
    ? label(range.start_month)
    : m.calendar_date_range({
        start: label(range.start_month),
        end: label(range.end_month),
      });
}

function export_timeline(
  range: GanttExportRange,
  scale: GanttScale,
): GanttTimeline {
  const first_day = day_number(month_start(range.start_month));
  const last_day = day_number(month_start(range.end_month + 1)) - 1;
  const { day_width } = GANTT_SCALES[scale];
  return {
    first_day,
    last_day,
    day_width,
    width: (last_day - first_day + 1) * day_width,
  };
}

/** Tasks overlapping the days, with group counts recalculated. */
export function filter_export_rows(
  rows: GanttRow[],
  first_day: number,
  last_day: number,
): GanttRow[] {
  const result: GanttRow[] = [];
  let group: Extract<GanttRow, { kind: "group" }> | null = null;
  for (const row of rows) {
    if (row.kind === "group") {
      group = { ...row, count: 0 };
    } else if (ranges_intersect(row.entry.range, first_day, last_day)) {
      if (group && group.count === 0) {
        result.push(group);
      }
      if (group) {
        group.count += 1;
      }
      result.push(row);
    }
  }
  return result;
}

export function count_export_tasks(
  rows: GanttRow[],
  range: GanttExportRange,
): number {
  const { first_day, last_day } = export_timeline(range, "day");
  return rows.filter(
    (row) =>
      row.kind === "task" &&
      ranges_intersect(row.entry.range, first_day, last_day),
  ).length;
}

/** The task color as shown in the exported theme, not the app's theme. */
function task_accent(color: string, theme: ExportTheme): string {
  const preset = task_color_presets.find((item) =>
    is_preset_color(color, item),
  );
  return export_accent(preset ? preset[theme] : color, theme);
}

function fit_measured_text(
  value: string,
  max_width: number,
  measure: (value: string) => number,
): string {
  if (measure(value) <= max_width) {
    return value;
  }
  // Whole code points, so emoji are never cut in half.
  const characters = Array.from(value);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(`${characters.slice(0, middle).join("")}…`) <= max_width) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return `${characters.slice(0, low).join("")}…`;
}

interface MeasuredRow {
  row: GanttRow;
  height: number;
  title_lines: string[];
}

function measure_row(row: GanttRow, measure: MeasureText): MeasuredRow {
  if (row.kind === "group") {
    return { row, height: GROUP_HEIGHT, title_lines: [] };
  }
  const width = LIST_WIDTH - 40;
  const measure_title = (value: string) => measure(value, 13, true);
  const title = (row.entry.task.title || m.task_untitled()).replace(
    /\s+/g,
    " ",
  );
  let lines = wrap_export_text(title, width, measure_title);
  if (lines.length > MAX_TITLE_LINES) {
    const rest = lines.slice(MAX_TITLE_LINES - 1).join(" ");
    lines = [
      ...lines.slice(0, MAX_TITLE_LINES - 1),
      fit_measured_text(rest, width, measure_title),
    ];
  }
  return {
    row,
    height: lines.length * TITLE_LINE_HEIGHT + 30,
    title_lines: lines,
  };
}

/**
 * Splits rows by height. A page never ends with a group row, and a group
 * continuing on the next page repeats its name there.
 */
function paginate_rows(
  rows: MeasuredRow[],
  max_height: number,
): MeasuredRow[][] {
  const pages: MeasuredRow[][] = [];
  let page: MeasuredRow[] = [];
  let height = 0;
  let group: MeasuredRow | null = null;
  for (const [index, row] of rows.entries()) {
    const is_group = row.row.kind === "group";
    if (is_group) {
      group = row;
    }
    const needed = row.height + (is_group ? (rows[index + 1]?.height ?? 0) : 0);
    if (page.length > 0 && height + needed > max_height) {
      pages.push(page);
      page = is_group || !group ? [] : [group];
      height = page.reduce((sum, item) => sum + item.height, 0);
    }
    page.push(row);
    height += row.height;
  }
  if (page.length > 0) {
    pages.push(page);
  }
  return pages;
}

/** Consecutive month ranges whose timelines fit the width. */
function split_range(
  range: GanttExportRange,
  scale: GanttScale,
  max_width: number,
): GanttExportRange[] {
  const parts: GanttExportRange[] = [];
  let start_month = range.start_month;
  for (let month = start_month; month <= range.end_month; month += 1) {
    if (
      month > start_month &&
      export_timeline({ start_month, end_month: month }, scale).width >
        max_width
    ) {
      parts.push({ start_month, end_month: month - 1 });
      start_month = month;
    }
  }
  parts.push({ start_month, end_month: range.end_month });
  return parts;
}

/** Where the rows start, below the optional heading and the date header. */
function rows_top(options: GanttExportOptions): number {
  return (
    PADDING +
    (options.show_title ? TITLE_HEIGHT : 0) +
    (options.show_details ? DETAILS_HEIGHT : 0) +
    HEADER_ROW_HEIGHT * 2
  );
}

function draw_page(
  input: GanttExportInput,
  options: GanttExportOptions,
  range: GanttExportRange,
  rows: MeasuredRow[],
  page_label: string,
  measure: MeasureText,
): Omit<GanttExportPage, "pdf"> {
  const palette = PALETTES[options.theme];
  const timeline = export_timeline(range, options.scale);
  const left = PADDING + LIST_WIDTH;
  const right = left + timeline.width;
  const body_height = rows.reduce((sum, row) => sum + row.height, 0);
  const body_top = rows_top(options);
  const bottom = body_top + body_height;
  const width = right + PADDING;
  const shapes: ExportShape[] = [];

  const rect = (
    x: number,
    y: number,
    rect_width: number,
    height: number,
    fill: string,
  ) => shapes.push({ kind: "rect", x, y, width: rect_width, height, fill });
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    color: string,
    max_width: number,
    bold = false,
  ) => {
    const fitted = fit_measured_text(value, max_width, (candidate) =>
      measure(candidate, size, bold),
    );
    shapes.push({
      kind: "text",
      x,
      y,
      value: fitted,
      size,
      bold,
      color,
      max_width,
    });
  };

  const heading_width = width - PADDING * 2;
  if (options.show_title) {
    text(
      input.title,
      PADDING,
      PADDING + 24,
      24,
      palette.text,
      heading_width,
      true,
    );
  }
  if (options.show_details) {
    const label_width = page_label ? measure(page_label, 13, false) : 0;
    const details_y = PADDING + (options.show_title ? TITLE_HEIGHT : 0) + 14;
    text(
      [
        export_range_label(range),
        m.gantt_summary({
          // The whole export, not only the rows on this page.
          count: count_export_tasks(input.rows, input.range),
        }),
        m.gantt_export_date({
          date: formatDate(input.today, { dateStyle: "medium" }),
        }),
      ].join(" · "),
      PADDING,
      details_y,
      13,
      palette.secondary_text,
      heading_width - label_width - 16,
    );
    if (page_label) {
      text(
        page_label,
        width - PADDING - label_width,
        details_y,
        13,
        palette.secondary_text,
        label_width + PADDING,
      );
    }
  }

  const header_top = body_top - HEADER_ROW_HEIGHT * 2;
  rect(
    PADDING,
    header_top,
    right - PADDING,
    HEADER_ROW_HEIGHT * 2,
    palette.weekday,
  );
  rect(PADDING, body_top, right - PADDING, body_height, palette.day);
  text(
    m.gantt_task_header(),
    PADDING + 12,
    body_top - 10,
    12,
    palette.weekday_text,
    LIST_WIDTH - 24,
    true,
  );

  const lower_cells = gantt_header_cells(
    timeline,
    options.scale,
    options.week_start,
  );
  if (options.scale === "day") {
    for (const cell of lower_cells) {
      const weekday = date_from_day_number(cell.day).getDay();
      if (weekday === 0 || weekday === 6) {
        rect(
          left + cell.x,
          body_top,
          cell.width,
          body_height,
          palette.outside_day,
        );
      }
    }
  }
  // Group bands cover the weekend shading but stay under the grid lines.
  let top = body_top;
  for (const { row, height } of rows) {
    if (row.kind === "group") {
      rect(PADDING, top, right - PADDING, height, palette.outside_day);
    }
    top += height;
  }
  for (const cell of lower_cells) {
    const middle = body_top - HEADER_ROW_HEIGHT;
    rect(left + cell.x, middle, 1, bottom - middle, palette.border);
    const label = gantt_lower_label(cell, options.scale);
    const text_width = measure(label, 11, false);
    // Clipped edge cells are too narrow for a readable label.
    if (text_width <= cell.width - 2) {
      text(
        label,
        left + cell.x + (cell.width - text_width) / 2,
        body_top - 10,
        11,
        palette.weekday_text,
        cell.width - 2,
      );
    }
  }
  for (const cell of gantt_header_cells(
    timeline,
    options.scale === "month" ? "year" : "month",
  )) {
    rect(left + cell.x, header_top, 1, HEADER_ROW_HEIGHT, palette.border);
    text(
      gantt_upper_label(cell, options.scale),
      left + cell.x + 8,
      header_top + 19,
      12,
      palette.weekday_text,
      cell.width - 12,
      true,
    );
  }
  rect(left, body_top - HEADER_ROW_HEIGHT, timeline.width, 1, palette.border);

  const today_day = day_number(input.today);
  if (today_day >= timeline.first_day && today_day <= timeline.last_day) {
    rect(
      left + (today_day - timeline.first_day + 0.5) * timeline.day_width - 1,
      body_top,
      2,
      body_height,
      palette.today,
    );
  }

  top = body_top;
  for (const { row, height, title_lines } of rows) {
    if (row.kind === "group") {
      const count = formatNumber(row.count);
      const count_width = measure(count, 12, false);
      text(
        gantt_group_name(row),
        PADDING + 12,
        top + 21,
        12,
        palette.text,
        LIST_WIDTH - 36 - count_width,
        true,
      );
      text(
        count,
        left - 12 - count_width,
        top + 21,
        12,
        palette.secondary_text,
        count_width + 12,
      );
    } else {
      const { entry } = row;
      const accent = task_accent(entry.task.color, options.theme);
      rect(
        PADDING + 12,
        top + 10,
        4,
        height - 20,
        entry.archived ? palette.secondary_text : accent,
      );
      title_lines.forEach((line, index) =>
        text(
          line,
          PADDING + 26,
          top + 20 + index * TITLE_LINE_HEIGHT,
          13,
          entry.archived ? palette.secondary_text : palette.text,
          LIST_WIDTH - 40,
          true,
        ),
      );
      text(
        [
          gantt_range_label(task_dates(entry.task), input.today),
          gantt_status_label(entry),
        ]
          .filter(Boolean)
          .join(" · "),
        PADDING + 26,
        top + 20 + title_lines.length * TITLE_LINE_HEIGHT,
        11,
        palette.secondary_text,
        LIST_WIDTH - 40,
      );

      const start = Math.max(entry.range.start_day, timeline.first_day);
      const end = Math.min(entry.range.end_day, timeline.last_day);
      const x = left + (start - timeline.first_day) * timeline.day_width;
      const bar_width = Math.max(4, (end - start + 1) * timeline.day_width);
      const bar_x = Math.min(x, right - bar_width);
      const bar_top = top + (height - BAR_HEIGHT) / 2;
      shapes.push({
        kind: "rect",
        x: bar_x,
        y: bar_top,
        width: bar_width,
        height: BAR_HEIGHT,
        fill: entry.archived
          ? palette.subdued_card
          : mix_colors(accent, palette.card, 0.3),
        stroke: entry.archived
          ? palette.secondary_text
          : entry.range.invalid
            ? "#dc2626"
            : mix_colors(accent, palette.border, 0.75),
        dash: entry.archived ? [2, 3] : undefined,
      });
      if (options.show_bar_titles && bar_width >= 56) {
        text(
          (entry.task.title || m.task_untitled()).replace(/\s+/g, " "),
          bar_x + 8,
          bar_top + 16,
          12,
          entry.archived ? palette.secondary_text : palette.text,
          bar_width - 16,
        );
      }
    }
    rect(PADDING, top + height - 1, right - PADDING, 1, palette.border);
    top += height;
  }
  rect(left - 1, header_top, 1, bottom - header_top, palette.border);
  shapes.push({
    kind: "rect",
    x: PADDING,
    y: header_top,
    width: right - PADDING,
    height: bottom - header_top,
    stroke: palette.border,
  });
  return {
    width,
    height: bottom + PADDING,
    background: palette.page,
    shapes,
  };
}

/**
 * Lays out the export once for both renderers. PNG and fit-to-content PDF are
 * a single page; paper sizes split the months and rows to stay readable.
 */
export function layout_gantt_export(
  input: GanttExportInput,
  options: GanttExportOptions,
  measure: MeasureText,
): GanttExportPage[] {
  const measured_rows = (range: GanttExportRange) => {
    const { first_day, last_day } = export_timeline(range, options.scale);
    return filter_export_rows(input.rows, first_day, last_day).map((row) =>
      measure_row(row, measure),
    );
  };

  if (options.format === "png" || options.paper === "fit") {
    const rows = measured_rows(input.range);
    if (rows.length === 0) {
      return [];
    }
    const page = draw_page(input, options, input.range, rows, "", measure);
    return [
      {
        ...page,
        pdf: {
          width: page.width * POINTS_PER_PIXEL,
          height: page.height * POINTS_PER_PIXEL,
          scale: POINTS_PER_PIXEL,
          margin: 0,
        },
      },
    ];
  }

  const paper = PAPERS[options.paper];
  const usable_width = paper.width - PAPER_MARGIN * 2;
  const usable_height = paper.height - PAPER_MARGIN * 2;
  const chrome_width = LIST_WIDTH + PADDING * 2;
  const ranges = split_range(
    input.range,
    options.scale,
    usable_width / MIN_PAPER_SCALE - chrome_width,
  );
  // One scale for the whole document, set by its widest page.
  const scale = Math.min(
    POINTS_PER_PIXEL,
    ...ranges.map(
      (range) =>
        usable_width /
        (export_timeline(range, options.scale).width + chrome_width),
    ),
  );
  const pages = ranges.flatMap((range) =>
    paginate_rows(
      measured_rows(range),
      usable_height / scale - rows_top(options) - PADDING,
    ).map((rows) => ({ range, rows })),
  );
  return pages.map(({ range, rows }, index) => ({
    ...draw_page(
      input,
      options,
      range,
      rows,
      pages.length > 1
        ? `${formatNumber(index + 1)} / ${formatNumber(pages.length)}`
        : "",
      measure,
    ),
    pdf: { ...paper, scale, margin: PAPER_MARGIN },
  }));
}

export function gantt_png_size(page: GanttExportPage, dpi: number) {
  const scale = normalized_dpi(dpi) / LOGICAL_DPI;
  return {
    width: Math.ceil(page.width * scale),
    height: Math.ceil(page.height * scale),
  };
}

/** Whether to warn before exporting. */
export function is_large_gantt_export(
  pages: GanttExportPage[],
  options: GanttExportOptions,
): boolean {
  return pages.some((page) => {
    if (options.format === "pdf") {
      return (
        page.pdf.width > LARGE_PDF_SIDE || page.pdf.height > LARGE_PDF_SIDE
      );
    }
    const size = gantt_png_size(page, options.dpi);
    return is_large_image(size.width, size.height);
  });
}

function canvas_font(size: number, bold: boolean): string {
  return `${bold ? "600 " : ""}${size}px system-ui, sans-serif`;
}

export function create_canvas_measure(): MeasureText {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) {
    throw new Error("Canvas is unavailable");
  }
  let font = "";
  return (value, size, bold) => {
    const next = canvas_font(size, bold);
    if (next !== font) {
      font = next;
      context.font = next;
    }
    return context.measureText(value).width;
  };
}

/** Draws a page at the context's current transform, in logical pixels. */
export function draw_gantt_canvas(
  context: CanvasRenderingContext2D,
  page: GanttExportPage,
) {
  context.fillStyle = page.background;
  context.fillRect(0, 0, page.width, page.height);
  for (const shape of page.shapes) {
    if (shape.kind === "text") {
      context.font = canvas_font(shape.size, shape.bold);
      context.fillStyle = shape.color;
      context.fillText(shape.value, shape.x, shape.y);
      continue;
    }
    if (shape.fill) {
      context.fillStyle = shape.fill;
      context.fillRect(shape.x, shape.y, shape.width, shape.height);
    }
    if (shape.stroke) {
      context.strokeStyle = shape.stroke;
      context.lineWidth = 1;
      context.setLineDash(shape.dash ?? []);
      context.strokeRect(
        shape.x + 0.5,
        shape.y + 0.5,
        shape.width - 1,
        shape.height - 1,
      );
    }
  }
  context.setLineDash([]);
}

export async function build_gantt_pdf(
  pages: GanttExportPage[],
  outline_font?: PdfOutlineFont,
): Promise<Uint8Array> {
  const { document, fonts } = await create_pdf_document(
    m.gantt_export_document_title(),
    outline_font,
  );
  for (const layout of pages) {
    const { width, height, scale, margin } = layout.pdf;
    const page = document.addPage([width, height]);
    const x = (value: number) => margin + value * scale;
    const y = (value: number) => height - margin - value * scale;
    page.drawRectangle({
      x: 0,
      y: 0,
      width,
      height,
      color: pdf_color(layout.background),
    });
    for (const shape of layout.shapes) {
      if (shape.kind === "text") {
        // Intl may use narrow spaces the PDF fonts do not have. Widths differ
        // slightly from the canvas fonts used for layout, so fit once more.
        const value = fit_pdf_text(
          fonts,
          shape.value.replace(/[\u2009\u202f]/g, " "),
          shape.size,
          shape.max_width * 1.08,
        );
        draw_pdf_text(
          page,
          fonts,
          value,
          x(shape.x),
          y(shape.y),
          shape.size * scale,
          shape.color,
        );
        continue;
      }
      page.drawRectangle({
        x: x(shape.x),
        y: y(shape.y + shape.height),
        width: shape.width * scale,
        height: shape.height * scale,
        color: shape.fill ? pdf_color(shape.fill) : undefined,
        borderColor: shape.stroke ? pdf_color(shape.stroke) : undefined,
        borderWidth: shape.stroke ? scale : 0,
        borderDashArray: shape.dash?.map((value) => value * scale),
      });
    }
    await next_frame();
  }
  return document.save({ useObjectStreams: false });
}

export async function render_gantt_export(
  pages: GanttExportPage[],
  options: GanttExportOptions,
): Promise<Blob> {
  if (pages.length === 0) {
    throw new Error("Gantt export is empty");
  }
  if (options.format === "pdf") {
    const outline_font = await load_pdf_outline_font(
      pages.flatMap((page) =>
        page.shapes.flatMap((shape) =>
          shape.kind === "text" ? [shape.value] : [],
        ),
      ),
    );
    const pdf = await build_gantt_pdf(pages, outline_font);
    return new Blob([pdf as Uint8Array<ArrayBuffer>], {
      type: "application/pdf",
    });
  }
  const [page] = pages;
  const size = gantt_png_size(page, options.dpi);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Canvas is unavailable");
  }
  const scale = normalized_dpi(options.dpi) / LOGICAL_DPI;
  context.scale(scale, scale);
  draw_gantt_canvas(context, page);
  return canvas_png_blob(canvas, options.dpi);
}
