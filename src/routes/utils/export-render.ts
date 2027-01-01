// Drawing, PDF text, and file helpers shared by the calendar and Gantt exports.
import * as m from "#lib/paraglide/messages.js";
import { getLocale } from "#lib/i18n/index.js";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { invoke } from "@tauri-apps/api/core";
import type { Color, PDFDocument, PDFFont, PDFPage } from "pdf-lib";

type FontkitModule = typeof import("@pdf-lib/fontkit");
type FontkitFont = ReturnType<FontkitModule["create"]>;
type FontkitCollection = { fonts: FontkitFont[] };
type PdfRgb = typeof import("pdf-lib").rgb;

let pdf_rgb: PdfRgb | undefined;
export type ExportTheme = "light" | "dark";
export type ExportFormat = "png" | "pdf";

export const LOGICAL_DPI = 96;
// Larger images still export, after a warning: they need a lot of memory and
// not every program opens them.
const LARGE_IMAGE_DIMENSION = 16_384;
const LARGE_IMAGE_AREA = 30_000_000;

export const PALETTES = {
  light: {
    page: "#f8fafc",
    text: "#0f172a",
    secondary_text: "#64748b",
    weekday: "#e2e8f0",
    weekday_text: "#475569",
    day: "#ffffff",
    outside_day: "#f1f5f9",
    outside_text: "#94a3b8",
    border: "#cbd5e1",
    card: "#ffffff",
    subdued_card: "#f1f5f9",
    preview_card: "#f8fafc",
    today: "#0f172a",
    today_text: "#ffffff",
  },
  dark: {
    page: "#0f172a",
    text: "#f8fafc",
    secondary_text: "#94a3b8",
    weekday: "#1e293b",
    weekday_text: "#cbd5e1",
    day: "#111827",
    outside_day: "#172033",
    outside_text: "#64748b",
    border: "#334155",
    card: "#1e293b",
    subdued_card: "#202a3b",
    preview_card: "#172033",
    today: "#f8fafc",
    today_text: "#0f172a",
  },
} as const;

export function rounded_rect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  context.beginPath();
  if (typeof context.roundRect === "function") {
    context.roundRect(x, y, width, height, radius);
    return;
  }
  const r = Math.min(radius, width / 2, height / 2);
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

export function fit_text(
  context: CanvasRenderingContext2D,
  value: string,
  max_width: number,
): string {
  if (context.measureText(value).width <= max_width) {
    return value;
  }
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (context.measureText(`${value.slice(0, middle)}…`).width <= max_width) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return `${value.slice(0, low)}…`;
}

export function wrap_export_text(
  value: string,
  max_width: number,
  measure: (value: string) => number,
): string[] {
  const lines: string[] = [];
  for (const paragraph of (value || " ").split("\n")) {
    let current = "";
    for (const character of Array.from(paragraph || " ")) {
      const candidate = `${current}${character}`;
      if (!current || measure(candidate) <= max_width) {
        current = candidate;
        continue;
      }

      const break_at = current.lastIndexOf(" ");
      if (break_at > 0) {
        lines.push(current.slice(0, break_at));
        current = current.slice(break_at + 1);
        if (measure(`${current}${character}`) > max_width) {
          lines.push(current);
          current = character;
        } else {
          current += character;
        }
      } else {
        lines.push(current);
        current = character;
      }
    }
    lines.push(current.trimEnd() || " ");
  }
  return lines;
}

export function wrap_text(
  context: CanvasRenderingContext2D,
  value: string,
  max_width: number,
): string[] {
  return wrap_export_text(
    value,
    max_width,
    (candidate) => context.measureText(candidate).width,
  );
}

export function export_accent(color: string, theme: ExportTheme): string {
  const match = color.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!match) {
    return color || (theme === "dark" ? "#94a3b8" : "#64748b");
  }
  const value =
    match[1].length === 3
      ? match[1]
          .split("")
          .map((part) => `${part}${part}`)
          .join("")
      : match[1];
  const channels = [0, 2, 4].map((offset) =>
    Number.parseInt(value.slice(offset, offset + 2), 16),
  );
  const luminance =
    (channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722) / 255;
  if (theme === "dark" && luminance < 0.28) {
    return `rgb(${channels.map((channel) => Math.round(channel + (255 - channel) * 0.5)).join(", ")})`;
  }
  if (theme === "light" && luminance > 0.88) {
    return `rgb(${channels.map((channel) => Math.round(channel * 0.62)).join(", ")})`;
  }
  return color;
}

function color_channels(color: string): [number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];
  if (hex) {
    const full =
      hex.length === 3 ? Array.from(hex, (part) => part + part).join("") : hex;
    return [0, 2, 4].map((at) =>
      Number.parseInt(full.slice(at, at + 2), 16),
    ) as [number, number, number];
  }
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(color);
  return rgb
    ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
    : [100, 116, 139];
}

/** Mixes opaque colors into an `rgb()` value both renderers understand. */
export function mix_colors(
  color: string,
  base: string,
  amount: number,
): string {
  const under = color_channels(base);
  const mixed = color_channels(color).map((channel, index) =>
    Math.round(channel * amount + under[index] * (1 - amount)),
  );
  return `rgb(${mixed.join(", ")})`;
}

export function normalized_dpi(value: number): number {
  if (!Number.isFinite(value)) {
    return 96;
  }
  return Math.min(300, Math.max(72, Math.round(value)));
}

export function is_large_image(width: number, height: number): boolean {
  return (
    width > LARGE_IMAGE_DIMENSION ||
    height > LARGE_IMAGE_DIMENSION ||
    width * height > LARGE_IMAGE_AREA
  );
}

/**
 * Lets the UI paint between steps. Hidden or minimized windows pause animation
 * frames, so a timer keeps the export going there.
 */
export function next_frame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
      setTimeout(resolve, 100);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export function canvas_blob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        // Browsers return nothing for a canvas beyond their own size limit.
        blob ? resolve(blob) : reject(new Error(m.export_too_large_error())),
      type,
      quality,
    );
  });
}

function write_u32(buffer: Uint8Array, offset: number, value: number) {
  new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength).setUint32(
    offset,
    value,
    false,
  );
}

function read_u32(buffer: Uint8Array, offset: number): number {
  return new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  ).getUint32(offset, false);
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concat_bytes(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function add_png_dpi_metadata(png: Uint8Array, dpi: number): Uint8Array {
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  if (
    png.length < 33 ||
    !signature.every((byte, index) => png[index] === byte)
  ) {
    throw new Error(m.export_png_data_error());
  }
  const chunks: Uint8Array[] = [];
  let offset = 8;
  let inserted = false;
  while (offset + 12 <= png.length) {
    const length = read_u32(png, offset);
    const end = offset + 12 + length;
    if (end > png.length) {
      throw new Error(m.export_png_chunk_error());
    }
    const type = new TextDecoder().decode(png.slice(offset + 4, offset + 8));
    if (type !== "pHYs") {
      chunks.push(png.slice(offset, end));
    }
    if (type === "IHDR" && !inserted) {
      const pixels_per_meter = Math.round(normalized_dpi(dpi) / 0.0254);
      const physical = new Uint8Array(21);
      write_u32(physical, 0, 9);
      physical.set([112, 72, 89, 115], 4);
      write_u32(physical, 8, pixels_per_meter);
      write_u32(physical, 12, pixels_per_meter);
      physical[16] = 1;
      write_u32(physical, 17, crc32(physical.slice(4, 17)));
      chunks.push(physical);
      inserted = true;
    }
    offset = end;
  }
  if (!inserted || offset !== png.length) {
    throw new Error(m.export_png_structure_error());
  }
  return concat_bytes([signature, ...chunks]);
}

export async function canvas_png_blob(
  canvas: HTMLCanvasElement,
  dpi: number,
): Promise<Blob> {
  const png = new Uint8Array(
    await (await canvas_blob(canvas, "image/png")).arrayBuffer(),
  );
  const metadata = add_png_dpi_metadata(png, normalized_dpi(dpi));
  return new Blob([metadata as Uint8Array<ArrayBuffer>], {
    type: "image/png",
  });
}

export function pdf_color(value: string): Color {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const expanded =
      hex[1].length === 3
        ? hex[1]
            .split("")
            .map((part) => `${part}${part}`)
            .join("")
        : hex[1];
    if (!pdf_rgb) {
      throw new Error(m.export_pdf_color_error());
    }
    return pdf_rgb(
      Number.parseInt(expanded.slice(0, 2), 16) / 255,
      Number.parseInt(expanded.slice(2, 4), 16) / 255,
      Number.parseInt(expanded.slice(4, 6), 16) / 255,
    );
  }
  const channels = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(value);
  if (!pdf_rgb) {
    throw new Error(m.export_pdf_color_error());
  }
  if (channels) {
    return pdf_rgb(
      Number(channels[1]) / 255,
      Number(channels[2]) / 255,
      Number(channels[3]) / 255,
    );
  }
  return pdf_rgb(0.39, 0.45, 0.55);
}

export interface PdfFonts {
  fallbacks: PDFFont[];
  outline?: PdfOutlineFont;
}

type FontkitPathCommand =
  | { command: "moveTo" | "lineTo"; args: [number, number] }
  | { command: "quadraticCurveTo"; args: [number, number, number, number] }
  | {
      command: "bezierCurveTo";
      args: [number, number, number, number, number, number];
    }
  | { command: "closePath"; args: [] };

export interface PdfOutlineFont {
  unitsPerEm: number;
  hasGlyphForCodePoint(code_point: number): boolean;
  layout(value: string): {
    glyphs: Array<{ path: { commands: FontkitPathCommand[] } }>;
    positions: Array<{
      xAdvance: number;
      yAdvance: number;
      xOffset: number;
      yOffset: number;
    }>;
    advanceWidth: number;
  };
}

function pdf_standard_font_for_character(
  fonts: PdfFonts,
  character: string,
): PDFFont | undefined {
  for (const font of fonts.fallbacks) {
    try {
      font.encodeText(character);
      return font;
    } catch {
      // Try the next non-embedded standard font.
    }
  }
  return undefined;
}

function outline_font_supports(
  font: PdfOutlineFont | undefined,
  character: string,
): boolean {
  const code_point = character.codePointAt(0);
  return (
    code_point !== undefined && Boolean(font?.hasGlyphForCodePoint(code_point))
  );
}

export function pdf_safe_text(fonts: PdfFonts, value: string): string {
  return Array.from(value)
    .map((character) => {
      if (pdf_standard_font_for_character(fonts, character)) {
        return character;
      }
      return outline_font_supports(fonts.outline, character) ? character : "?";
    })
    .join("");
}

export function pdf_text_width(
  fonts: PdfFonts,
  value: string,
  size: number,
): number {
  return Array.from(value).reduce((width, character) => {
    const standard = pdf_standard_font_for_character(fonts, character);
    if (standard) {
      return width + standard.widthOfTextAtSize(character, size);
    }
    if (outline_font_supports(fonts.outline, character)) {
      return (
        width +
        (fonts.outline!.layout(character).advanceWidth /
          fonts.outline!.unitsPerEm) *
          size
      );
    }
    return width + fonts.fallbacks[0].widthOfTextAtSize("?", size);
  }, 0);
}

function svg_number(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export function fontkit_path_to_flipped_svg(
  commands: FontkitPathCommand[],
): string {
  return commands
    .map((entry) => {
      const args = entry.args;
      switch (entry.command) {
        case "moveTo":
          return `M${svg_number(args[0]!)} ${svg_number(-args[1]!)}`;
        case "lineTo":
          return `L${svg_number(args[0]!)} ${svg_number(-args[1]!)}`;
        case "quadraticCurveTo":
          return `Q${svg_number(args[0]!)} ${svg_number(-args[1]!)} ${svg_number(args[2]!)} ${svg_number(-args[3]!)}`;
        case "bezierCurveTo":
          return `C${svg_number(args[0]!)} ${svg_number(-args[1]!)} ${svg_number(args[2]!)} ${svg_number(-args[3]!)} ${svg_number(args[4]!)} ${svg_number(-args[5]!)}`;
        case "closePath":
          return "Z";
      }
    })
    .join("");
}

function draw_outline_character(
  page: PDFPage,
  font: PdfOutlineFont,
  character: string,
  left: number,
  baseline: number,
  size: number,
  color: Color,
) {
  const run = font.layout(character);
  const glyph_scale = size / font.unitsPerEm;
  let pen_x = 0;
  let pen_y = 0;
  run.glyphs.forEach((glyph, index) => {
    const position = run.positions[index];
    if (!position) {
      return;
    }
    if (glyph.path.commands.length > 0) {
      page.drawSvgPath(fontkit_path_to_flipped_svg(glyph.path.commands), {
        x: left + (pen_x + position.xOffset) * glyph_scale,
        y: baseline + (pen_y + position.yOffset) * glyph_scale,
        scale: glyph_scale,
        color,
      });
    }
    pen_x += position.xAdvance;
    pen_y += position.yAdvance;
  });
}

export function fit_pdf_text(
  fonts: PdfFonts,
  value: string,
  size: number,
  max_width: number,
): string {
  const safe = pdf_safe_text(fonts, value);
  if (pdf_text_width(fonts, safe, size) <= max_width) {
    return safe;
  }
  const characters = Array.from(safe);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = `${characters.slice(0, middle).join("")}...`;
    if (pdf_text_width(fonts, candidate, size) <= max_width) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return `${characters.slice(0, low).join("")}...`;
}

/** Draws text at page coordinates, outlining glyphs the standard fonts lack. */
export function draw_pdf_text(
  page: PDFPage,
  fonts: PdfFonts,
  value: string,
  left: number,
  baseline: number,
  size: number,
  color: string,
) {
  const safe = pdf_safe_text(fonts, value);
  let run = "";
  let run_font: PDFFont | undefined;
  let pen_x = left;
  const flush = () => {
    if (!run || !run_font) {
      return;
    }
    page.drawText(run, {
      x: pen_x,
      y: baseline,
      size,
      font: run_font,
      color: pdf_color(color),
    });
    pen_x += run_font.widthOfTextAtSize(run, size);
    run = "";
  };
  for (const character of Array.from(safe)) {
    const character_font = pdf_standard_font_for_character(fonts, character);
    if (
      !character_font &&
      fonts.outline &&
      outline_font_supports(fonts.outline, character)
    ) {
      flush();
      draw_outline_character(
        page,
        fonts.outline,
        character,
        pen_x,
        baseline,
        size,
        pdf_color(color),
      );
      pen_x += pdf_text_width(fonts, character, size);
      run_font = undefined;
      continue;
    }
    const selected_font = character_font ?? fonts.fallbacks[0];
    if (run_font && selected_font !== run_font) {
      flush();
    }
    run_font = selected_font;
    run += character_font ? character : "?";
  }
  flush();
}

export async function create_pdf_document(
  title: string,
  outline_font?: PdfOutlineFont,
): Promise<{ document: PDFDocument; fonts: PdfFonts }> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  pdf_rgb = rgb;
  const document = await PDFDocument.create();
  // PDF has no CSS-like system font fallback. These standard fonts are supplied
  // by the viewer and add no font files to the exported document.
  const fonts: PdfFonts = {
    fallbacks: await Promise.all(
      [
        StandardFonts.Helvetica,
        StandardFonts.TimesRoman,
        StandardFonts.Courier,
        StandardFonts.Symbol,
        StandardFonts.ZapfDingbats,
      ].map((font) => document.embedFont(font)),
    ),
    outline: outline_font,
  };
  document.setTitle(title);
  document.setCreator("Cardbe");
  return { document, fonts };
}

/** Variable fonts default to their thinnest weight, which is hard to read. */
function regular_weight(font: FontkitFont): FontkitFont {
  const variable = font as FontkitFont & {
    variationAxes?: Record<string, { min: number; max: number }>;
    getVariation?: (settings: Record<string, number>) => FontkitFont;
  };
  const weight = variable.variationAxes?.wght;
  return weight && weight.min <= 400 && weight.max >= 400
    ? (variable.getVariation?.({ wght: 400 }) ?? font)
    : font;
}

async function create_pdf_outline_font(
  font_data: ArrayBuffer | Uint8Array,
  simplified: boolean,
): Promise<PdfOutlineFont> {
  // The package's ESM build exports a default object, but its declarations only list named members.
  const { default: fontkit } =
    (await import("@pdf-lib/fontkit")) as unknown as { default: FontkitModule };
  const bytes =
    font_data instanceof Uint8Array ? font_data : new Uint8Array(font_data);
  const loaded = fontkit.create(bytes) as FontkitFont | FontkitCollection;
  if (!("fonts" in loaded)) {
    return regular_weight(loaded) as unknown as PdfOutlineFont;
  }
  const preferred_name = simplified
    ? /(?:CJK|Sans|PingFang|Heiti|Songti)-?SC|YaHei|SimSun|Simplified/i
    : /(?:TC|Traditional|JhengHei|PingFang)/i;
  const preferred = loaded.fonts.find((candidate) =>
    preferred_name.test(candidate.postscriptName ?? ""),
  );
  const selected = preferred ?? loaded.fonts[0];
  if (!selected) {
    throw new Error(m.export_font_empty());
  }
  return regular_weight(selected) as unknown as PdfOutlineFont;
}

const pdf_fonts = new Map<boolean, Promise<ArrayBuffer>>();

function load_pdf_font(simplified: boolean): Promise<ArrayBuffer> {
  let font = pdf_fonts.get(simplified);
  if (!font) {
    font = invoke<ArrayBuffer>("get_calendar_pdf_font", { simplified }).catch(
      (error) => {
        pdf_fonts.delete(simplified);
        throw error;
      },
    );
    pdf_fonts.set(simplified, font);
  }
  return font;
}

/** The system font with CJK outlines, loaded only when the text needs it. */
export async function load_pdf_outline_font(
  texts: Iterable<string>,
): Promise<PdfOutlineFont | undefined> {
  const locale = getLocale();
  const simplified = locale === "zh-CN";
  // Non-ASCII text needs font outlines; the ASCII range includes control characters.
  /* oxlint-disable no-control-regex */
  const needs_outlines =
    locale !== "en" ||
    Array.from(texts).some((text) => /[^\x00-\x7f]/.test(text));
  /* oxlint-enable no-control-regex */
  return needs_outlines
    ? create_pdf_outline_font(await load_pdf_font(simplified), simplified)
    : undefined;
}

export function safe_filename_stem(filename: string, fallback: string): string {
  const without_extension = filename.trim().replace(/\.(png|pdf)$/i, "");
  return (
    without_extension
      // Windows filenames cannot contain ASCII control characters.
      // oxlint-disable-next-line no-control-regex
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
      .replace(/\s+/g, " ") || fallback
  );
}

function safe_filename(
  filename: string,
  format: ExportFormat,
  fallback: string,
): string {
  return `${safe_filename_stem(filename, fallback)}.${format}`;
}

export async function save_export(
  blob: Blob,
  filename: string,
  format: ExportFormat,
  fallback_name: string,
): Promise<boolean> {
  const file_path = await save({
    filters: [
      {
        name: format === "pdf" ? m.export_pdf_document() : m.export_png_image(),
        extensions: [format],
      },
    ],
    defaultPath: safe_filename(filename, format, fallback_name),
  });
  if (!file_path) {
    return false;
  }
  await writeFile(file_path, new Uint8Array(await blob.arrayBuffer()));
  return true;
}
