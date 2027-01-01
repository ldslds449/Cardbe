/** Board views in their default tab order, which the user can change. */
export const WORKSPACE_VIEWS = [
  "board",
  "calendar",
  "gantt",
  "flow",
  "table",
  "statistics",
] as const;

export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

/** Moves `id` to the place of `target`; null when nothing would move. */
export function reordered_ids<Id>(
  ids: readonly Id[],
  id: Id,
  target: Id | undefined,
): Id[] | null {
  const from = ids.indexOf(id);
  const to = target === undefined ? -1 : ids.indexOf(target);
  if (from === -1 || to === -1 || from === to) {
    return null;
  }
  const next = [...ids];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Shown in place of the board like a Focus, under an ID no Focus uses. */
export const HOME_PAGE_ID = "home";

/** The full Notes page, shown in place of the board like the home page. */
export const NOTES_PAGE_ID = "notes";

/** The All tasks page, shown in place of the board like the home page. */
export const ALL_TASKS_PAGE_ID = "all-tasks";
