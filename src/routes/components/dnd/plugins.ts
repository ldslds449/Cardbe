import {
  Accessibility,
  AutoScroller,
  Cursor,
  Feedback,
  type DragDropManager,
  type DropAnimationFunction,
} from "@dnd-kit/dom";
import { Plugin } from "@dnd-kit/abstract";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";

const SCROLL_VIEWPORT = "[data-slot='scroll-area-viewport']";

/**
 * Replaces dnd-kit's Cursor and PreventSelection plugins. Each inserts a
 * `* { … !important }` rule when a drag starts and removes it when it ends;
 * on a large board every insertion or removal restyles the whole document, on
 * top of the restyle dnd-kit's own drag stylesheet already causes: a visible
 * hitch as a card is picked up and dropped. Clearing the selection keeps text
 * from being selected without restyling anything, at the cost of the global
 * grabbing cursor.
 *
 * It extends Cursor only for dnd-kit's plugin type and immediately disposes
 * Cursor's own effect, which does nothing until a drag starts.
 */
class DragSelectionGuard extends Cursor {
  constructor(manager: DragDropManager) {
    super(manager);
    this.destroy();

    const clear_selection = () => window.getSelection()?.removeAllRanges();
    const start = () => {
      clear_selection();
      document.addEventListener("selectionchange", clear_selection, {
        capture: true,
      });
    };
    const end = () => {
      document.removeEventListener("selectionchange", clear_selection, {
        capture: true,
      });
    };
    const unsubscribe = [
      manager.monitor.addEventListener("dragstart", start),
      manager.monitor.addEventListener("dragend", end),
    ];
    this.destroy = () => {
      end();
      unsubscribe.forEach((listener) => listener());
    };
  }
}

/**
 * Feedback keeps the dragged element in the top layer until its drop animation
 * ends, so it paints over the workspace tabs and toolbars when it returns to a
 * slot scrolled out of view. Clip it to the scroll area it came from.
 */
class ScrollAreaClip extends Plugin<DragDropManager> {
  constructor(manager: DragDropManager) {
    super(manager);
    let frame = 0;
    let clipped: HTMLElement | null = null;
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      clipped?.style.removeProperty("clip-path");
      clipped = null;
    };
    const start = () => {
      stop();
      let viewport: HTMLElement | null = null;
      const clip = () => {
        // Svelte may replace the dragged element while it moves between
        // lists, so follow the current source on every frame.
        const source = manager.dragOperation.source?.element;
        if (
          source instanceof HTMLElement &&
          source !== clipped &&
          source.isConnected
        ) {
          clipped?.style.removeProperty("clip-path");
          clipped = source;
          viewport = source.closest<HTMLElement>(SCROLL_VIEWPORT) ?? viewport;
        }
        const element = clipped;
        if (
          !element ||
          !viewport ||
          !element.isConnected ||
          (manager.dragOperation.status.idle &&
            !element.hasAttribute("popover"))
        ) {
          stop();
          return;
        }
        const box = element.getBoundingClientRect();
        const view = viewport.getBoundingClientRect();
        const top = Math.max(0, view.top - box.top);
        const right = Math.max(0, box.right - view.right);
        const bottom = Math.max(0, box.bottom - view.bottom);
        const left = Math.max(0, view.left - box.left);
        if (top || right || bottom || left) {
          element.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
        } else {
          element.style.removeProperty("clip-path");
        }
        frame = requestAnimationFrame(clip);
      };
      clip();
    };
    const unsubscribe = manager.monitor.addEventListener("dragstart", start);
    this.destroy = () => {
      unsubscribe();
      stop();
    };
  }
}

const DROPPING_ATTRIBUTE = "data-dnd-dropping";

function contains(outer: DOMRect, inner: DOMRect) {
  return (
    inner.top >= outer.top &&
    inner.left >= outer.left &&
    inner.bottom <= outer.bottom &&
    inner.right <= outer.right
  );
}

/**
 * dnd-kit's drop animation, played only while the element stays inside the
 * scroll area it returns to. The animation runs on the compositor, while
 * ScrollAreaClip updates the clip on the main thread, which is busiest
 * right after a drop: a card returning to a slot scrolled out of view would
 * flash over the workspace tabs. Such drops settle without animating.
 */
const drop_animation: DropAnimationFunction = ({
  element,
  feedbackElement,
  placeholder,
  translate,
  moved,
}) => {
  if (!(feedbackElement instanceof HTMLElement)) {
    return;
  }
  const target = placeholder ?? element;
  const current = feedbackElement.getBoundingClientRect();
  const final = target.getBoundingClientRect();
  const view = target.closest(SCROLL_VIEWPORT)?.getBoundingClientRect();
  if (
    (!moved && feedbackElement === element) ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    (view && !(contains(view, current) && contains(view, final)))
  ) {
    return;
  }
  // Lifts the stylesheet's `!important` translate so the animation applies,
  // and stops a keyboard drag's translate transition from overriding it.
  feedbackElement.style.setProperty("--dnd-transition", "none");
  feedbackElement.setAttribute(DROPPING_ATTRIBUTE, "");
  const done = () => feedbackElement.removeAttribute(DROPPING_ATTRIBUTE);
  return feedbackElement
    .animate(
      {
        translate: [
          `${translate.x}px ${translate.y}px 0`,
          `${translate.x - current.left + final.left}px ${translate.y - current.top + final.top}px 0`,
        ],
      },
      { duration: 250, easing: "ease" },
    )
    .finished.then(done, done);
};

/** dnd-kit's default plugins, without the document-wide drag styles. */
export const drag_plugins = [
  Accessibility,
  AutoScroller,
  Feedback.configure({ dropAnimation: drop_animation }),
  DragSelectionGuard,
  ScrollAreaClip,
];

/**
 * Feedback lifts the dragged element into the top layer, above the workspace
 * tabs and toolbars. Keep it inside the scroll area it was picked up from.
 * Elements larger than that area (such as long columns) would snap to its
 * edge, and so would elements partly scrolled out of it when picked up, so
 * those move freely.
 */
export const drag_modifiers = [
  RestrictToElement.configure({
    element: (operation) => {
      const source = operation.source?.element;
      const viewport = source?.closest(SCROLL_VIEWPORT);
      if (!source || !viewport) {
        return null;
      }
      // Evaluated once when the drag starts, before the element moves.
      const rect = source.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      return rect.top >= view.top &&
        rect.left >= view.left &&
        rect.bottom <= view.bottom &&
        rect.right <= view.right
        ? viewport
        : null;
    },
  }),
];
