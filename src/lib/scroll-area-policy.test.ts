import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vite-plus/test";

const SRC = join(process.cwd(), "src");
const SKIP = new Set(["paraglide", "node_modules"]);
// Tailwind utilities and their CSS or inline-style forms.
const FORBIDDEN =
  /overflow-(?:auto|scroll|x-auto|y-auto|x-scroll|y-scroll)\b|overflow(?:-[xy])?\s*:\s*["']?(?:auto|scroll)\b|scrollbar-width|::-webkit-scrollbar|\[&::-webkit-scrollbar\]/;

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) {
      continue;
    }
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      yield* sources(path);
    } else if (
      /\.(svelte|css|html|ts|js)$/.test(name) &&
      !/\.test\.[jt]s$/.test(name)
    ) {
      yield path;
    }
  }
}

describe("scroll area policy", () => {
  it("recognizes native scrollbars in every form", () => {
    for (const line of [
      'class="overflow-y-auto"',
      "overflow: auto;",
      "overflow-x:scroll",
      'el.style.overflowY = "auto"; style="overflow-y: auto"',
      "scrollbar-width: thin;",
    ]) {
      expect(FORBIDDEN.test(line), line).toBe(true);
    }
    for (const line of [
      "overflow-hidden",
      "overflow: hidden;",
      "overflow: visible",
    ]) {
      expect(FORBIDDEN.test(line), line).toBe(false);
    }
  });

  it("uses ScrollArea instead of native scrollbars", () => {
    const offenders: string[] = [];
    for (const file of sources(SRC)) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (FORBIDDEN.test(line)) {
            offenders.push(`${relative(SRC, file)}:${index + 1}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});
