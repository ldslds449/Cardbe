import { m } from "#lib/paraglide/messages.js";
import { formatDate, formatDateTime } from "#lib/i18n/index.js";
import { due_status, type DueStatus } from "./due-status";
import { is_date_only } from "../../utils/task-date-range";

/** A short date for cards: the year only when it isn't the current one. */
export function short_date(time: Date, now: Date, with_time: boolean): string {
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    year: time.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
  };
  return with_time
    ? formatDateTime(time, { ...options, hour: "2-digit", minute: "2-digit" })
    : formatDate(time, options);
}

export function due_label(
  due_time: Date,
  now: Date,
  at_midnight = false,
): { text: string; status: DueStatus } {
  const date = short_date(due_time, now, !is_date_only(due_time, at_midnight));
  const status = due_status(due_time, now, at_midnight);
  return {
    text:
      status === "today"
        ? m.task_due_today({ date })
        : status === "soon"
          ? m.task_due_soon({ date })
          : date,
    status,
  };
}

export function due_label_class(status: DueStatus): string {
  return status === "overdue"
    ? "text-destructive"
    : status === "today" || status === "soon"
      ? "font-medium text-warning"
      : "text-muted-foreground";
}
