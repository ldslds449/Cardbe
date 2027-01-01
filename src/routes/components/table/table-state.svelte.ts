import { SvelteSet } from "svelte/reactivity";

import { logger } from "#lib/logger.js";
import type { SortField, SortRule } from "../../type/column.svelte";
import { DEFAULT_SORT_DIRECTION } from "../../utils/column-sort";
import {
  parse_column_order,
  parse_column_widths,
  parse_hidden_columns,
  parse_table_display,
  TABLE_COLUMN_WIDTH_LIMITS,
  TABLE_COLUMNS,
  type TableColumn,
  type TableColumnId,
  type TableColumnWidths,
  type TableDisplay,
  type TableGroup,
} from "./table";

const HIDDEN_KEY = "cardbe-table-hidden-columns";
const ORDER_KEY = "cardbe-table-column-order";
const WIDTHS_KEY = "cardbe-table-column-widths";
const DISPLAY_KEY = "cardbe-table-display";

function read_stored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function store(key: string, value: unknown) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch (error) {
    logger.warn("settings.table_columns_cache.failed", error);
  }
}

/**
 * How the table shows tasks. It outlives the view, which unmounts while
 * another view is open. Everything but the expanded rows, which last until
 * the app closes, is kept on this device.
 */
export class TableViewState {
  hidden_columns = $state<TableColumnId[]>(
    parse_hidden_columns(read_stored(HIDDEN_KEY)),
  );
  /** Every column, hidden ones included; the title always leads. */
  column_order = $state<TableColumnId[]>(
    parse_column_order(read_stored(ORDER_KEY)),
  );
  /** Widths of resized columns; the others keep their defaults. */
  column_widths = $state.raw<TableColumnWidths>(
    parse_column_widths(read_stored(WIDTHS_KEY)),
  );
  #display = $state.raw<TableDisplay>(
    parse_table_display(read_stored(DISPLAY_KEY), this.hidden_columns),
  );
  // Task IDs repeat across boards, so each entry names its board as well.
  #expanded = new SvelteSet<string>();

  get group(): TableGroup {
    return this.#display.group;
  }
  set group(group: TableGroup) {
    this.#set_display({ group });
  }

  get sort(): (SortRule & { field: SortField }) | null {
    return this.#display.sort;
  }
  set sort(sort: (SortRule & { field: SortField }) | null) {
    this.#set_display({ sort });
  }

  get show_archived(): boolean {
    return this.#display.show_archived;
  }
  set show_archived(show_archived: boolean) {
    this.#set_display({ show_archived });
  }

  #set_display(change: Partial<TableDisplay>) {
    this.#display = { ...this.#display, ...change };
    store(DISPLAY_KEY, this.#display);
  }

  set_column_width(id: TableColumnId, width: number, persist = true) {
    const { min, max } = TABLE_COLUMN_WIDTH_LIMITS;
    this.column_widths = {
      ...this.column_widths,
      [id]: Math.round(Math.min(max, Math.max(min, width))),
    };
    if (persist) {
      store(WIDTHS_KEY, this.column_widths);
    }
  }

  reset_column_width(id: TableColumnId) {
    const { [id]: _, ...others } = this.column_widths;
    this.column_widths = others;
    store(WIDTHS_KEY, this.column_widths);
  }

  reset_column_widths() {
    this.column_widths = {};
    store(WIDTHS_KEY, this.column_widths);
  }

  is_expanded(board_id: number | null, key: string): boolean {
    return this.#expanded.has(`${board_id}/${key}`);
  }

  set_expanded(board_id: number | null, keys: string[], expanded: boolean) {
    for (const key of keys) {
      if (expanded) {
        this.#expanded.add(`${board_id}/${key}`);
      } else {
        this.#expanded.delete(`${board_id}/${key}`);
      }
    }
  }

  /** Steps a field through its usual direction, the reverse, and no sort. */
  cycle_sort(field: SortField) {
    const first = DEFAULT_SORT_DIRECTION[field];
    if (this.sort?.field !== field) {
      this.sort = { field, direction: first };
    } else if (this.sort.direction === first) {
      this.sort = { field, direction: first === "asc" ? "desc" : "asc" };
    } else {
      this.sort = null;
    }
  }

  set_column_shown(id: TableColumnId, shown: boolean) {
    this.hidden_columns = shown
      ? this.hidden_columns.filter((hidden) => hidden !== id)
      : [...this.hidden_columns, id];
    // Sorting shows and clears in the header, so it ends with its column.
    const column: TableColumn | undefined = TABLE_COLUMNS.find(
      (candidate) => candidate.id === id,
    );
    if (!shown && this.sort && column?.sort_field === this.sort.field) {
      this.sort = null;
    }
    store(HIDDEN_KEY, this.hidden_columns);
  }

  /** Moves a column in front of another one, or to the end. */
  move_column(id: TableColumnId, before: TableColumnId | null) {
    if (id === "title" || before === "title" || id === before) {
      return;
    }
    const order = this.column_order.filter((column) => column !== id);
    order.splice(before ? order.indexOf(before) : order.length, 0, id);
    this.column_order = order;
    store(ORDER_KEY, order);
  }

  /** Swaps a column with the one before (-1) or after (1) it. */
  shift_column(id: TableColumnId, step: -1 | 1) {
    const index = this.column_order.indexOf(id);
    if (step === -1 && index > 1) {
      this.move_column(id, this.column_order[index - 1]);
    } else if (step === 1 && index < this.column_order.length - 1) {
      this.move_column(id, this.column_order[index + 2] ?? null);
    }
  }
}
