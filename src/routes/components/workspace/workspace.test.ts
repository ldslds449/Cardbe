import { expect, it } from "vite-plus/test";
import { reordered_ids } from "./workspace";

it("moves a board to the target's place in either direction", () => {
  expect(reordered_ids([1, 2, 3], 1, 3)).toEqual([2, 3, 1]);
  expect(reordered_ids([1, 2, 3], 3, 1)).toEqual([3, 1, 2]);
});

it("ignores moves past the ends, onto itself, or of unknown boards", () => {
  for (const [id, target] of [
    [1, undefined],
    [2, 2],
    [9, 1],
    [1, 9],
  ] as const) {
    expect(reordered_ids([1, 2, 3], id, target)).toBeNull();
  }
});
