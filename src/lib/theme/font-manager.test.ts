import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  emit: vi.fn(),
  listen: vi.fn(),
  error: vi.fn(),
}));
vi.mock("$app/env", () => ({ browser: true }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: mocks.emit,
  listen: mocks.listen,
}));
vi.mock("svelte-sonner", () => ({ toast: { error: mocks.error } }));
vi.mock("#lib/logger.js", () => ({ logger: { warn: vi.fn() } }));

const properties = new Map<string, string>();
const storage = new Map<string, string>();
const root = {
  style: {
    setProperty: (key: string, value: string) => properties.set(key, value),
    removeProperty: (key: string) => properties.delete(key),
  },
};
const localStorageStub = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

describe("interface font", () => {
  beforeAll(async () => {
    // Warm the transform cache outside test timeouts; Paraglide catalogs are large.
    await import("./font-manager.svelte");
  }, 30_000);
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    properties.clear();
    storage.clear();
    vi.stubGlobal("localStorage", localStorageStub);
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    mocks.invoke.mockResolvedValue(undefined);
    mocks.emit.mockResolvedValue(undefined);
    mocks.listen.mockResolvedValue(vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("applies immediately and caches only after the backend saves", async () => {
    const { fontState, selectFont } = await import("./font-manager.svelte");
    fontState.ready = true;
    let finish!: () => void;
    mocks.invoke.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const save = selectFont("微軟正黑體");
    expect(properties.get("--app-font")).toBe('"微軟正黑體"');
    expect(storage.has("cardbe-font")).toBe(false);
    finish();
    await save;
    expect(storage.get("cardbe-font")).toBe("微軟正黑體");
    expect(mocks.emit).toHaveBeenCalledWith("cardbe:font-changed");

    await selectFont(null);
    expect(mocks.invoke).toHaveBeenLastCalledWith("set_font_family", {
      family: null,
    });
    expect(properties.has("--app-font")).toBe(false);
    expect(storage.has("cardbe-font")).toBe(false);
  });

  it("restores the previous font when saving fails", async () => {
    storage.set("cardbe-font", "Arial");
    const { fontState, selectFont } = await import("./font-manager.svelte");
    fontState.ready = true;
    mocks.invoke.mockRejectedValueOnce({ code: "INTERNAL_ERROR" });
    await selectFont("Georgia");
    expect(fontState.family).toBe("Arial");
    expect(fontState.saving).toBe(false);
    expect(properties.get("--app-font")).toBe('"Arial"');
    expect(storage.get("cardbe-font")).toBe("Arial");
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it.each([
    ["Georgia", "Georgia"],
    [null, null],
  ])("replaces a stale cache with the backend font %s", async (saved, font) => {
    storage.set("cardbe-font", "Arial");
    mocks.invoke.mockResolvedValueOnce({ font_family: saved });
    const { fontState, initializeFont } = await import("./font-manager.svelte");
    const stop = initializeFont();
    await vi.waitFor(() => expect(fontState.ready).toBe(true));
    expect(fontState.family).toBe(font);
    expect(storage.get("cardbe-font") ?? null).toBe(font);
    stop?.();
  });

  it.each([
    ["Segoe UI", '"Segoe UI"'],
    ['x", serif; color: red', undefined],
    ["x\\", undefined],
    ["x\ny", undefined],
    [null, undefined],
  ])("restores only valid cached fonts at startup: %j", (cached, expected) => {
    if (cached !== null) {
      storage.set("cardbe-font", cached);
    }
    const script = readFileSync("src/app.html", "utf8").match(
      /<script>([\s\S]*?)<\/script>/,
    )![1];
    runInNewContext(script, {
      document: {
        documentElement: {
          ...root,
          dataset: {},
          classList: { toggle: vi.fn() },
        },
      },
      matchMedia: () => ({ matches: false }),
      localStorage: localStorageStub,
    });
    expect(properties.get("--app-font")).toBe(expected);
  });
});
