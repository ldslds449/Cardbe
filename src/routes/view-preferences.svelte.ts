import { logger } from "#lib/logger.js";
import {
  WORKSPACE_VIEWS,
  type WorkspaceView,
} from "./components/workspace/workspace";
import type { WeekStart } from "./utils/task-date-range";

const storageKey = "cardbe-view-preferences";

/** Root font size relative to the browser's, so spacing follows the text. */
export const FONT_SCALES = {
  small: 0.875,
  default: 1,
  large: 1.125,
  xlarge: 1.25,
} as const;
export type FontSize = keyof typeof FONT_SCALES;

/** Space between board columns, in rem. */
export const COLUMN_GAPS = { narrow: 0.5, default: 1, wide: 1.75 } as const;
export type ColumnGap = keyof typeof COLUMN_GAPS;

export const DENSITIES = ["compact", "default", "comfortable"] as const;
export type Density = (typeof DENSITIES)[number];

/** Height of a calendar task row, in rem. */
export const CALENDAR_ROW_HEIGHTS: Record<Density, number> = {
  compact: 1.5,
  default: 1.75,
  comfortable: 2.25,
};

/** Height of a Gantt row in pixels, at the default font size. */
export const GANTT_ROW_HEIGHTS: Record<Density, number> = {
  compact: 28,
  default: 36,
  comfortable: 48,
};

/** Gantt day widths relative to the scale's own; each gives whole pixels. */
export const GANTT_ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export type GanttZoom = (typeof GANTT_ZOOMS)[number];

/** What board cards can leave out, and whether each shows by default. */
const CARD_FIELD_DEFAULTS = {
  priority: true,
  waiting: true,
  start: false,
  due: true,
  recurrence: true,
  created: false,
  labels: true,
  checklist: true,
  description: true,
  description_length: true,
} as const;
export type CardField = keyof typeof CARD_FIELD_DEFAULTS;
export const CARD_FIELDS = Object.keys(CARD_FIELD_DEFAULTS) as CardField[];
export const DEFAULT_HIDDEN_CARD_FIELDS: readonly CardField[] =
  CARD_FIELDS.filter((field) => !CARD_FIELD_DEFAULTS[field]);

/** Lines a card title may take; longer ones end in an ellipsis. */
export const CARD_TITLE_LINES = {
  all: undefined,
  one: 1,
  two: 2,
  three: 3,
} as const;
export type CardTitleLines = keyof typeof CARD_TITLE_LINES;

/** Unfinished checklist items an expanded card lists. */
export const CARD_CHECKLIST_LIMITS = {
  progress: 0,
  three: 3,
  default: 5,
  ten: 10,
  all: Infinity,
} as const;
export type CardChecklistLimit = keyof typeof CARD_CHECKLIST_LIMITS;

/** Height of an expanded card's description before it is cut, in pixels. */
export const CARD_DESCRIPTION_HEIGHTS = {
  short: 80,
  default: 160,
  tall: 320,
  full: Infinity,
} as const;
export type CardDescriptionHeight = keyof typeof CARD_DESCRIPTION_HEIGHTS;

export interface ViewPreferences {
  font_size: FontSize;
  week_start: WeekStart;
  column_gap: ColumnGap;
  card_density: Density;
  /** Only the fields that were changed, so new ones start at their default. */
  card_fields: Partial<Record<CardField, boolean>>;
  card_title_lines: CardTitleLines;
  card_checklist_limit: CardChecklistLimit;
  card_description_height: CardDescriptionHeight;
  calendar_mode: "month" | "week";
  calendar_show_archived: boolean;
  calendar_show_recurring: boolean;
  calendar_hide_weekends: boolean;
  gantt_scale: "day" | "week" | "month";
  gantt_show_archived: boolean;
  calendar_row_height: Density;
  gantt_row_height: Density;
  gantt_zoom: GanttZoom;
  table_density: Density;
  flow_show_grid: boolean;
  flow_snap_to_grid: boolean;
  /** Read `workspace_views` instead, which always has every view. */
  view_order: readonly WorkspaceView[];
}

const one_of =
  (...allowed: readonly unknown[]) =>
  (value: unknown) =>
    allowed.includes(value);
const is_boolean = (value: unknown) => typeof value === "boolean";

// Each preference with its default, which keeps the original look, and the
// check its stored value has to pass.
const PREFERENCES: {
  [Key in keyof ViewPreferences]: [
    fallback: ViewPreferences[Key],
    valid: (value: unknown) => boolean,
  ];
} = {
  font_size: ["default", one_of(...Object.keys(FONT_SCALES))],
  week_start: [0, one_of(0, 1)],
  column_gap: ["default", one_of(...Object.keys(COLUMN_GAPS))],
  card_density: ["default", one_of(...DENSITIES)],
  card_fields: [
    {},
    (value) =>
      typeof value === "object" &&
      value !== null &&
      Object.entries(value).every(
        ([field, shown]) =>
          Object.hasOwn(CARD_FIELD_DEFAULTS, field) && is_boolean(shown),
      ),
  ],
  card_title_lines: ["all", one_of(...Object.keys(CARD_TITLE_LINES))],
  card_checklist_limit: [
    "default",
    one_of(...Object.keys(CARD_CHECKLIST_LIMITS)),
  ],
  card_description_height: [
    "default",
    one_of(...Object.keys(CARD_DESCRIPTION_HEIGHTS)),
  ],
  calendar_mode: ["month", one_of("month", "week")],
  calendar_show_archived: [false, is_boolean],
  calendar_show_recurring: [true, is_boolean],
  calendar_hide_weekends: [false, is_boolean],
  gantt_scale: ["day", one_of("day", "week", "month")],
  gantt_show_archived: [false, is_boolean],
  calendar_row_height: ["default", one_of(...DENSITIES)],
  gantt_row_height: ["default", one_of(...DENSITIES)],
  gantt_zoom: [1, one_of(...GANTT_ZOOMS)],
  table_density: ["default", one_of(...DENSITIES)],
  flow_show_grid: [true, is_boolean],
  flow_snap_to_grid: [false, is_boolean],
  view_order: [
    [],
    (value) => Array.isArray(value) && value.every(one_of(...WORKSPACE_VIEWS)),
  ],
};

function read_stored(): ViewPreferences {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(
      globalThis.localStorage?.getItem(storageKey) ?? "{}",
    );
    if (parsed && typeof parsed === "object") {
      stored = parsed as Record<string, unknown>;
    }
  } catch {
    // Storage may be unavailable or corrupt; start with the defaults.
  }
  return Object.fromEntries(
    Object.entries(PREFERENCES).map(([key, [fallback, valid]]) => [
      key,
      valid(stored[key]) ? stored[key] : fallback,
    ]),
  ) as unknown as ViewPreferences;
}

/**
 * How views look on this device, shared by every board. These stay out of
 * SQLite, sync, and Undo.
 */
export class ViewPreferenceState {
  #values = $state.raw<ViewPreferences>(read_stored());
  #scales_window = $state(false);
  readonly hidden_card_fields: readonly CardField[] = $derived(
    CARD_FIELDS.filter(
      (field) =>
        !(this.#values.card_fields[field] ?? CARD_FIELD_DEFAULTS[field]),
    ),
  );

  /** Board views in tab order; views the stored order lacks come last. */
  readonly workspace_views: readonly WorkspaceView[] = $derived([
    ...new Set([...this.#values.view_order, ...WORKSPACE_VIEWS]),
  ]);

  constructor() {
    // Quick-add windows stay loaded in the background, so they pick up
    // changes made in the main window.
    globalThis.window?.addEventListener("storage", (event) => {
      if (event.key === storageKey) {
        this.#values = read_stored();
        this.#apply_font_size();
      }
    });
  }

  get values(): Readonly<ViewPreferences> {
    return this.#values;
  }

  set<Key extends keyof ViewPreferences>(
    key: Key,
    value: ViewPreferences[Key],
  ) {
    this.#values = { ...this.#values, [key]: value };
    this.#apply_font_size();
    try {
      globalThis.localStorage?.setItem(
        storageKey,
        JSON.stringify(this.#values),
      );
    } catch (error) {
      logger.warn("settings.view_preferences_cache.failed", error);
    }
  }

  /** Scale for sizes laid out in pixels; 1 in windows with a fixed size. */
  get font_scale(): number {
    return this.#scales_window ? FONT_SCALES[this.#values.font_size] : 1;
  }

  /**
   * Makes this window follow the font size. Only the main window does:
   * floating windows have their own zoom and remembered heights.
   */
  scale_window() {
    this.#scales_window = true;
    this.#apply_font_size();
  }

  set_card_field_shown(field: CardField, shown: boolean) {
    this.set("card_fields", { ...this.#values.card_fields, [field]: shown });
  }

  #apply_font_size() {
    if (this.#scales_window && typeof document !== "undefined") {
      document.documentElement.style.fontSize =
        this.font_scale === 1 ? "" : `${this.font_scale * 100}%`;
    }
  }
}

export const view_preferences = new ViewPreferenceState();
