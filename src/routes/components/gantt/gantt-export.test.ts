import { describe, expect, it, vi } from "vite-plus/test";

import { create_column } from "../../type/column.svelte";
import { create_task, type Task } from "../../type/task.svelte";
import { build_gantt_rows, type GanttScale } from "./gantt";
import {
  build_gantt_pdf,
  count_export_tasks,
  DEFAULT_EXPORT_MONTHS,
  default_export_range,
  filter_export_rows,
  is_large_gantt_export,
  layout_gantt_export,
  MAX_EXPORT_MONTHS,
  month_index,
  month_value,
  normalize_export_range,
  parse_month_value,
  type ExportShape,
  type GanttExportOptions,
  type GanttExportPage,
} from "./gantt-export";
import { mix_colors, next_frame } from "../../utils/export-render";
import { day_number } from "../../utils/task-date-range";

const today = new Date(2026, 8, 10);
const september = month_index(today);
const measure = (value: string, size: number) =>
  Array.from(value).length * size * 0.6;

function task(id: string, start: Date | undefined, due: Date | undefined) {
  const result = create_task(id, `Title ${id}`, "", "#3b82f6");
  result.start_time = start;
  result.due_time = due;
  return result;
}

function rows_for(...groups: Task[][]) {
  return build_gantt_rows(
    groups.map((tasks, index) =>
      create_column(`column_${index}`, `Column ${index}`, "", tasks),
    ),
    "",
  ).rows;
}

function layout(
  rows: ReturnType<typeof rows_for>,
  overrides: Partial<GanttExportOptions> = {},
  range = { start_month: september, end_month: september },
) {
  return layout_gantt_export(
    { title: "Roadmap", rows, range, today },
    {
      format: "png",
      theme: "light",
      scale: "day",
      dpi: 96,
      paper: "a4",
      show_title: true,
      show_details: true,
      show_bar_titles: true,
      ...overrides,
    },
    measure,
  );
}

function texts(page: GanttExportPage): string[] {
  return page.shapes.flatMap((shape) =>
    shape.kind === "text" ? [shape.value] : [],
  );
}

function bars(page: GanttExportPage) {
  return page.shapes.filter(
    (shape): shape is Extract<ExportShape, { kind: "rect" }> =>
      shape.kind === "rect" && !!shape.fill && !!shape.stroke,
  );
}

describe("gantt export range", () => {
  it("round-trips month values and rejects invalid ones", () => {
    expect(month_value(september)).toBe("2026-09");
    expect(parse_month_value("2026-09")).toBe(september);
    expect(parse_month_value("2026-13")).toBeNull();
  });

  it("orders and limits the range", () => {
    expect(normalize_export_range(10, 5)).toEqual({
      start_month: 10,
      end_month: 10,
    });
    expect(normalize_export_range(0, 999).end_month).toBe(
      MAX_EXPORT_MONTHS - 1,
    );
  });

  it("covers every task by default, or months around today when too many", () => {
    const near = rows_for([
      task("a", new Date(2026, 7, 30), new Date(2026, 9, 2)),
    ]);
    expect(default_export_range(near, today)).toEqual({
      start_month: september - 1,
      end_month: september + 1,
    });
    const far = rows_for([
      task("a", new Date(1990, 0, 1), new Date(2090, 0, 1)),
    ]);
    const range = default_export_range(far, today);
    expect(range.start_month).toBeLessThanOrEqual(september);
    expect(range.end_month).toBeGreaterThanOrEqual(september);
    expect(range.end_month - range.start_month).toBe(DEFAULT_EXPORT_MONTHS - 1);
  });

  it("drops tasks and groups outside the range and recounts", () => {
    const rows = rows_for(
      [
        task("in", undefined, new Date(2026, 8, 5)),
        task("out", undefined, new Date(2026, 10, 5)),
      ],
      [task("later", undefined, new Date(2026, 11, 5))],
    );
    const filtered = filter_export_rows(
      rows,
      day_number(new Date(2026, 8, 1)),
      day_number(new Date(2026, 8, 30)),
    );
    expect(filtered).toHaveLength(2);
    expect(filtered[0]).toMatchObject({ kind: "group", count: 1 });
    // The view's own rows keep their counts.
    expect(rows[0]).toMatchObject({ count: 2 });
    expect(
      count_export_tasks(rows, {
        start_month: september,
        end_month: september,
      }),
    ).toBe(1);
  });
});

describe("gantt export layout", () => {
  it("clips bars to the exported months", () => {
    const [page] = layout(
      rows_for([task("long", new Date(2026, 0, 1), new Date(2027, 0, 1))]),
    );
    const [bar] = bars(page);
    expect(bar.width).toBe(30 * 36);
    expect(bar.x + bar.width).toBeLessThan(page.width);
  });

  it("keeps every shape inside the page at each scale", () => {
    const long = task("x", new Date(2026, 8, 30), new Date(2026, 8, 30));
    long.title = "這是一個非常長的任務標題🎉".repeat(20);
    for (const scale of ["day", "week", "month"] as GanttScale[]) {
      const [page] = layout(rows_for([long]), { scale });
      for (const shape of page.shapes) {
        const width =
          shape.kind === "rect"
            ? shape.width
            : measure(shape.value, shape.size);
        expect(shape.x).toBeGreaterThanOrEqual(0);
        expect(shape.x + width).toBeLessThanOrEqual(page.width + 0.01);
      }
      expect(texts(page).some((value) => value.endsWith("…"))).toBe(true);
      expect(texts(page).every((value) => value.isWellFormed())).toBe(true);
    }
  });

  it("draws the today line only when today is in range", () => {
    const rows = rows_for([
      task("a", new Date(2026, 7, 1), new Date(2026, 9, 30)),
    ]);
    const lines = (month: number) =>
      layout(
        rows,
        {},
        { start_month: month, end_month: month },
      )[0].shapes.filter((shape) => shape.kind === "rect" && shape.width === 2);
    expect(lines(september)).toHaveLength(1);
    expect(lines(september + 1)).toHaveLength(0);
  });

  it("leaves short labels room for wider PDF fonts", () => {
    const [page] = layout(
      rows_for([task("a", new Date(2026, 0, 1), new Date(2026, 11, 31))]),
      { scale: "month" },
      { start_month: september - 8, end_month: september + 3 },
    );
    const month = page.shapes.find(
      (shape) => shape.kind === "text" && shape.value === "Jan",
    );
    expect(month).toMatchObject({ kind: "text", max_width: 31 * 4 - 2 });
  });

  it("returns no page when the range has no tasks", () => {
    expect(
      layout(rows_for([task("a", undefined, new Date(2027, 0, 1))])),
    ).toEqual([]);
  });

  it("repeats the header and group name on paper pages", () => {
    const tasks = Array.from({ length: 60 }, (_, index) =>
      task(`t${index}`, undefined, new Date(2026, 8, 1 + (index % 28))),
    );
    const pages = layout(rows_for(tasks), { format: "pdf", paper: "a4" });
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(texts(page)).toContain("Column 0");
      expect(texts(page).some((value) => value.includes("60"))).toBe(true);
      const { width, height, scale, margin } = page.pdf;
      expect(page.width * scale).toBeLessThanOrEqual(width - margin * 2 + 0.01);
      expect(page.height * scale).toBeLessThanOrEqual(
        height - margin * 2 + 0.01,
      );
    }
    const titles = pages.flatMap(texts);
    for (const { title } of tasks) {
      expect(titles).toContain(title);
    }
  });

  it("splits long timelines across paper pages at a readable scale", () => {
    const pages = layout(
      rows_for([task("a", new Date(2026, 0, 1), new Date(2026, 11, 31))]),
      { format: "pdf", paper: "a4" },
      { start_month: september - 8, end_month: september + 3 },
    );
    expect(pages).toHaveLength(12);
    expect(pages.every((page) => page.pdf.scale >= 0.5)).toBe(true);
  });

  it("reports oversized images and pages", () => {
    const rows = rows_for([
      task("a", new Date(2024, 0, 1), new Date(2027, 11, 31)),
    ]);
    const range = { start_month: september - 24, end_month: september + 15 };
    for (const [format, paper, expected] of [
      ["png", "a4", true],
      ["pdf", "fit", true],
      ["pdf", "a4", false],
    ] as const) {
      const options = { format, paper, scale: "day" as const };
      expect(
        is_large_gantt_export(layout(rows, options, range), {
          ...options,
          theme: "light",
          dpi: 150,
          show_title: true,
          show_details: true,
          show_bar_titles: true,
        }),
      ).toBe(expected);
    }
  });

  it("mixes hex and rgb colors", () => {
    expect(mix_colors("#000", "rgb(200, 100, 0)", 0.5)).toBe("rgb(100, 50, 0)");
  });
});

describe("gantt export heading", () => {
  it("leaves out the title and details and closes their space", () => {
    const rows = rows_for([
      task("a", new Date(2026, 8, 1), new Date(2026, 8, 9)),
    ]);
    const [full] = layout(rows);
    const [bare] = layout(rows, { show_title: false, show_details: false });
    const [title_only] = layout(rows, { show_details: false });
    const added = texts(full).filter((value) => !texts(bare).includes(value));
    expect(added).toHaveLength(2);
    expect(added[0]).toBe("Roadmap");
    expect(texts(title_only)).toContain("Roadmap");
    expect(texts(title_only)).not.toContain(added[1]);
    expect(bare.height).toBeLessThan(title_only.height);
    expect(title_only.height).toBeLessThan(full.height);
    expect(
      Math.min(...bare.shapes.map((shape) => shape.y)),
    ).toBeGreaterThanOrEqual(0);
  });
});

it("can leave the task names off the bars but keeps them in the list", () => {
  const rows = rows_for([
    task("a", new Date(2026, 8, 1), new Date(2026, 8, 9)),
  ]);
  const names = (show_bar_titles: boolean) => {
    const [page] = layout(rows, { show_bar_titles });
    expect(bars(page)).toHaveLength(1);
    return texts(page).filter((value) => value === "Title a").length;
  };
  expect(names(true)).toBe(2);
  expect(names(false)).toBe(1);
});

describe("gantt PDF", () => {
  it("draws vector pages without images or embedded fonts", async () => {
    const pages = layout(
      rows_for([task("a", new Date(2026, 8, 1), new Date(2026, 8, 9))]),
      { format: "pdf" },
    );
    const source = new TextDecoder().decode(await build_gantt_pdf(pages));
    expect(source.startsWith("%PDF-")).toBe(true);
    expect(source.match(/\/Type \/Page\b/g)).toHaveLength(pages.length);
    expect(source).not.toContain("/Subtype /Image");
    expect(source).not.toMatch(/\/FontFile(?:2|3)?\b/);
  }, 15_000);

  it("keeps going while a hidden window pauses animation frames", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    try {
      await expect(next_frame()).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
