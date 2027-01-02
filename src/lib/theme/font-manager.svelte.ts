import { browser } from "$app/env";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { toast } from "svelte-sonner";
import {
  parseCommandError,
  translateCommandError,
} from "#lib/command-errors.js";
import { logger } from "#lib/logger.js";
import { m } from "#lib/paraglide/messages.js";

const cacheKey = "cardbe-font";
let revision = 0;

/** Mirrors the backend validation; the name is placed inside a quoted CSS string. */
export function isFontFamily(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    value.trim() === value &&
    [...value].length <= 128 &&
    !/["\\\p{Cc}]/u.test(value)
  );
}

function cachedFamily(): string | null {
  if (browser) {
    try {
      const cached = localStorage.getItem(cacheKey);
      return isFontFamily(cached) ? cached : null;
    } catch {
      // Storage may be unavailable; the backend remains authoritative.
    }
  }
  return null;
}

/** `family` is `null` when the system default font is used. */
export const fontState = $state({
  family: cachedFamily(),
  ready: false,
  saving: false,
});

function cache(family: string | null) {
  try {
    if (family === null) {
      localStorage.removeItem(cacheKey);
    } else {
      localStorage.setItem(cacheKey, family);
    }
  } catch (error) {
    logger.warn("settings.font_cache.failed", error);
  }
}

function applyFont(family: string | null) {
  fontState.family = family;
  const { style } = document.documentElement;
  if (family === null) {
    style.removeProperty("--app-font");
  } else {
    style.setProperty("--app-font", `"${family}"`);
  }
}

export async function selectFont(family: string | null) {
  if (
    (family !== null && !isFontFamily(family)) ||
    family === fontState.family ||
    fontState.saving ||
    !fontState.ready
  ) {
    return;
  }
  const previous = fontState.family;
  revision++;
  fontState.saving = true;
  applyFont(family);
  try {
    if (isTauri()) {
      await invoke("set_font_family", { family });
    }
    cache(family);
  } catch (error) {
    applyFont(previous);
    toast.error(translateCommandError(parseCommandError(error)));
    return;
  } finally {
    fontState.saving = false;
  }
  if (isTauri()) {
    try {
      await emit("cardbe:font-changed");
    } catch (error) {
      logger.warn("settings.font_broadcast.failed", error);
    }
  }
}

export function initializeFont() {
  if (!isTauri()) {
    // The public share viewer keeps the default font.
    fontState.ready = true;
    return;
  }
  let disposed = false;
  let unlisten: (() => void) | undefined;
  applyFont(fontState.family);
  const refresh = async () => {
    if (fontState.saving) {
      return;
    }
    const currentRevision = ++revision;
    try {
      const settings = await invoke<{ font_family?: unknown }>("get_settings");
      if (disposed || currentRevision !== revision || fontState.saving) {
        return;
      }
      const family = isFontFamily(settings.font_family)
        ? settings.font_family
        : null;
      applyFont(family);
      cache(family);
    } catch (error) {
      logger.warn("settings.font_load.failed", error);
      if (!disposed) {
        toast.error(m.font_load_error(), {
          description: translateCommandError(parseCommandError(error)),
        });
      }
    } finally {
      if (!disposed) {
        fontState.ready = true;
      }
    }
  };
  // Events can arrive out of order; always read the last committed font.
  void listen("cardbe:font-changed", () => void refresh())
    .then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
        void refresh();
      }
    })
    .catch((error) => {
      logger.warn("settings.font_listen.failed", error);
      if (!disposed) {
        void refresh();
      }
    });
  window.addEventListener("focus", refresh);
  return () => {
    disposed = true;
    unlisten?.();
    window.removeEventListener("focus", refresh);
  };
}
