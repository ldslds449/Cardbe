import { tick } from "svelte";

/**
 * Waits for a value that appears once a component mounts. Editors created
 * during a mode or layout switch can take more than one tick to report their
 * handle, so retry for a few frames before giving up.
 */
export async function waitFor<T>(
  read: () => T | null | undefined,
  frames = 10,
): Promise<T | null> {
  await tick();
  for (let frame = 0; ; frame += 1) {
    const value = read();
    if (value) {
      return value;
    }
    if (frame >= frames) {
      return null;
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}
