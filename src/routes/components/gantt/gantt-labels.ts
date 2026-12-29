import { formatDate, formatNumber } from "#lib/i18n/index.js";
import * as m from "#lib/paraglide/messages.js";
import {
  date_from_day_number,
  is_date_only,
  type TaskDates,
} from "../../utils/task-date-range";
import type { GanttHeaderCell, GanttRow, GanttScale, GanttTask } from "./gantt";

// Labels shared by the Gantt view and its export.

function format_task_time(
  date: Date,
  at_midnight: boolean | undefined,
  include_year: boolean,
): string {
  return formatDate(date, {
    year: include_year ? "numeric" : undefined,
    month: "short",
    day: "numeric",
    ...(is_date_only(date, at_midnight)
      ? {}
      : { hour: "2-digit", minute: "2-digit", hour12: false }),
  });
}

/** Start and due times, with the year when either is outside `today`'s year. */
export function gantt_range_label(dates: TaskDates, today: Date): string {
  const include_year = [dates.start_time, dates.due_time].some(
    (time) => time && time.getFullYear() !== today.getFullYear(),
  );
  const start = dates.start_time
    ? format_task_time(dates.start_time, dates.start_at_midnight, include_year)
    : "";
  const due = dates.due_time
    ? format_task_time(dates.due_time, dates.due_at_midnight, include_year)
    : "";
  return start && due
    ? m.calendar_date_range({ start, end: due })
    : start || due;
}

export function gantt_status_label(entry: GanttTask): string {
  return entry.archived
    ? m.explorer_archived()
    : entry.range.kind === "start"
      ? m.calendar_starts()
      : entry.range.invalid
        ? m.calendar_invalid_range()
        : entry.range.kind === "due"
          ? m.task_due_date()
          : "";
}

export function gantt_upper_label(
  cell: GanttHeaderCell,
  scale: GanttScale,
): string {
  const date = date_from_day_number(cell.day);
  return scale === "month"
    ? formatDate(date, { year: "numeric" })
    : formatDate(date, { year: "numeric", month: "long" });
}

export function gantt_lower_label(
  cell: GanttHeaderCell,
  scale: GanttScale,
): string {
  const date = date_from_day_number(cell.day);
  if (scale === "day") {
    return formatNumber(date.getDate());
  }
  return scale === "week"
    ? formatDate(date, { month: "numeric", day: "numeric" })
    : formatDate(date, { month: "short" });
}

export function gantt_group_name(
  row: Extract<GanttRow, { kind: "group" }>,
): string {
  return row.column ? row.column.name : m.explorer_archived();
}
