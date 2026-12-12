import { translateCommandError } from "#lib/command-errors.js";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "svelte-sonner";

import { clone_focus, type Focus } from "./type/focus";

/**
 * The saved Focuses. Changes apply immediately and roll back when the
 * backend rejects them.
 */
export class FocusStore {
  views = $state<Focus[]>([]);
  loaded = $state(false);
  private saving: Promise<void> = Promise.resolve();
  // The views the backend last accepted, restored when a save fails.
  private persisted: Focus[] = [];

  async load(): Promise<void> {
    try {
      const views = await invoke<Focus[] | null>("get_focuses");
      // Null before any view was saved.
      this.views = views ?? [];
      this.persisted = this.views;
    } catch (error) {
      toast.error(translateCommandError(error));
    } finally {
      this.loaded = true;
    }
  }

  /** Resolves once every change so far has been saved or rolled back. */
  settled(): Promise<void> {
    return this.saving;
  }

  find(id: string): Focus | undefined {
    return this.views.find((view) => view.id === id);
  }

  save(view: Focus): Promise<boolean> {
    const previous = this.views;
    const index = previous.findIndex((candidate) => candidate.id === view.id);
    const next =
      index < 0
        ? [...previous, clone_focus(view)]
        : previous.map((candidate, i) =>
            i === index ? clone_focus(view) : candidate,
          );
    return this.replace(next);
  }

  remove(id: string): Promise<boolean> {
    const previous = this.views;
    return this.replace(previous.filter((view) => view.id !== id));
  }

  /** Moves a view to `index` in the list. */
  move(id: string, index: number): Promise<boolean> {
    const previous = this.views;
    const view = previous.find((candidate) => candidate.id === id);
    if (!view) {
      return Promise.resolve(false);
    }
    const next = previous.filter((candidate) => candidate !== view);
    next.splice(Math.max(0, Math.min(index, next.length)), 0, view);
    return this.replace(next);
  }

  private replace(next: Focus[]): Promise<boolean> {
    this.views = next;
    return this.persist(next);
  }

  // Saves run in order so a slow earlier save cannot overwrite a later one.
  private persist(next: Focus[]): Promise<boolean> {
    const result = this.saving.then(() =>
      invoke("set_focuses", { views: $state.snapshot(next) }).then(
        () => {
          this.persisted = next;
          return true;
        },
        (error) => {
          // An earlier change in this chain may also have failed, so return
          // to what was last saved rather than to the state before this one.
          if (this.views === next) {
            this.views = this.persisted;
          }
          toast.error(translateCommandError(error));
          return false;
        },
      ),
    );
    this.saving = result.then(() => undefined);
    return result;
  }
}
