import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { WORKSPACE_VIEWS } from "./components/workspace/workspace";
import { LayoutWidthState } from "./layout-widths.svelte";
import { ViewPreferenceState } from "./view-preferences.svelte";

let stored: Map<string, string>;
const KEY = "cardbe-view-preferences";

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("starts with the defaults when nothing valid is stored", () => {
  const defaults = new ViewPreferenceState().values;
  expect(defaults).toMatchObject({
    font_size: "default",
    week_start: 0,
    column_gap: "default",
    card_density: "default",
    card_fields: {},
    card_title_lines: "all",
    calendar_hide_weekends: false,
  });
  for (const value of ["{", "null", "3", "[]"]) {
    stored.set(KEY, value);
    expect(new ViewPreferenceState().values).toEqual(defaults);
  }
});

it("checks each stored preference alone", () => {
  stored.set(
    KEY,
    JSON.stringify({
      font_size: "toString",
      week_start: 3,
      column_gap: "wide",
      card_fields: { labels: false, title: false },
      card_title_lines: 2,
      calendar_mode: "week",
      gantt_show_archived: "yes",
    }),
  );
  expect(new ViewPreferenceState().values).toMatchObject({
    font_size: "default",
    week_start: 0,
    column_gap: "wide",
    card_fields: {},
    card_title_lines: "all",
    calendar_mode: "week",
    gantt_show_archived: false,
  });
});

it("remembers changes", () => {
  const state = new ViewPreferenceState();
  state.set("gantt_scale", "month");
  state.set_card_field_shown("labels", false);
  state.set_card_field_shown("due", false);
  state.set_card_field_shown("labels", true);
  state.set("card_checklist_limit", "all");
  state.set("card_description_height", "full");
  const reloaded = new ViewPreferenceState();
  expect(reloaded.values).toMatchObject({
    gantt_scale: "month",
    card_checklist_limit: "all",
    card_description_height: "full",
  });
  expect(reloaded.hidden_card_fields).toEqual(["start", "due", "created"]);
});

it("hides optional card fields until they are turned on", () => {
  stored.set(KEY, JSON.stringify({ card_fields: { due: false } }));
  const state = new ViewPreferenceState();
  expect(state.hidden_card_fields).toEqual(["start", "due", "created"]);
  state.set_card_field_shown("start", true);
  expect(state.hidden_card_fields).toEqual(["due", "created"]);
});

it("follows changes made in another window", () => {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const state = new ViewPreferenceState();
  stored.set(KEY, JSON.stringify({ week_start: 1 }));
  target.dispatchEvent(Object.assign(new Event("storage"), { key: "other" }));
  expect(state.values.week_start).toBe(0);
  target.dispatchEvent(Object.assign(new Event("storage"), { key: KEY }));
  expect(state.values.week_start).toBe(1);
});

it("scales only windows that follow the font size", () => {
  const style = { fontSize: "" };
  vi.stubGlobal("document", { documentElement: { style } });
  const state = new ViewPreferenceState();
  state.set("font_size", "xlarge");
  expect(state.font_scale).toBe(1);
  expect(style.fontSize).toBe("");
  state.scale_window();
  expect(state.font_scale).toBe(1.25);
  expect(style.fontSize).toBe("125%");
  state.set("font_size", "default");
  expect(style.fontSize).toBe("");
});

it("remembers the Gantt task list width within its bounds", () => {
  const widths = new LayoutWidthState();
  widths.set_gantt_list_width(400);
  expect(new LayoutWidthState().gantt_list_width).toBe(400);
  widths.set_gantt_list_width(5);
  expect(new LayoutWidthState().gantt_list_width).toBe(160);
});

it("keeps every view in the tab order", () => {
  const state = new ViewPreferenceState();
  const defaults = state.workspace_views;
  expect(defaults).toEqual(WORKSPACE_VIEWS);
  state.set("view_order", ["table", "board", "table"]);
  const views = new ViewPreferenceState().workspace_views;
  expect(views.slice(0, 2)).toEqual(["table", "board"]);
  expect([...views].sort()).toEqual([...defaults].sort());
  stored.set(KEY, JSON.stringify({ view_order: ["table", "gone"] }));
  expect(new ViewPreferenceState().workspace_views).toEqual(defaults);
});
