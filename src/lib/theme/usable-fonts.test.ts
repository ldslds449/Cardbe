import { expect, it, vi } from "vite-plus/test";
import { filterUsableFonts } from "./usable-fonts";

it("drops only names that render like every fallback", async () => {
  const widths: Record<string, number> = {
    monospace: 100,
    serif: 80,
    // Same width as one fallback, so only the other one tells it apart.
    '"Courier", monospace': 100,
    '"Courier", serif': 100,
    '"Georgia", monospace': 90,
    '"Georgia", serif': 90,
    '"Rockwell Extra Bold", monospace': 100,
    '"Rockwell Extra Bold", serif': 80,
  };
  const pause = vi.fn(async () => {});
  await expect(
    filterUsableFonts(
      ["Courier", "Georgia", "Rockwell Extra Bold"],
      (family) => widths[family],
      pause,
    ),
  ).resolves.toEqual(["Courier", "Georgia"]);
});
