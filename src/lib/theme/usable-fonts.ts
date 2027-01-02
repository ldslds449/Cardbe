const sample = "mmmiiWW01 字型";
const fallbacks = ["monospace", "serif"];

/**
 * Drops names the webview cannot resolve. Windows also lists style variants such
 * as "Rockwell Extra Bold" as families, but CSS would silently ignore them.
 * `measure` returns the width of the sample text in a CSS font family.
 */
export async function filterUsableFonts(
  names: string[],
  measure: (family: string) => number,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve)),
): Promise<string[]> {
  const widths = fallbacks.map(measure);
  const usable: string[] = [];
  let started = performance.now();
  for (const name of names) {
    // An unknown name renders exactly like every fallback.
    if (
      fallbacks.some(
        (fallback, index) =>
          measure(`"${name}", ${fallback}`) !== widths[index],
      )
    ) {
      usable.push(name);
    }
    // Measuring loads each font, so let the interface respond in between.
    if (performance.now() - started > 8) {
      await pause();
      started = performance.now();
    }
  }
  return usable;
}

let checked: { key: string; fonts: Promise<string[]> } | undefined;

/** Checks an installed font list once until it changes. */
export function usableFonts(names: string[]): Promise<string[]> {
  const key = names.join("\n");
  if (checked?.key !== key) {
    const context = document.createElement("canvas").getContext("2d");
    checked = {
      key,
      fonts: context
        ? filterUsableFonts(names, (family) => {
            context.font = `32px ${family}`;
            return context.measureText(sample).width;
          })
        : Promise.resolve(names),
    };
  }
  return checked.fonts;
}
