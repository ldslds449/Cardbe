import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { count_occurrences } from "../../../routes/utils/markdown-outline";

// Text around a cursor is looked up on the other side, longest first;
// shorter probes are less likely to cross Markdown syntax.
const PROBE_LENGTHS = [40, 20, 8];

function head(text: string, length: number): string {
  return Array.from(text).slice(0, length).join("");
}

function tail(text: string, length: number): string {
  return Array.from(text).slice(-length).join("");
}

/** Finds the nth occurrence of text inside a single text block. */
export function textPosition(
  doc: ProseMirrorNode,
  text: string,
  occurrence: number,
): number | null {
  let seen = 0;
  let found: number | null = null;
  doc.descendants((node, position) => {
    if (found !== null) {
      return false;
    }
    if (!node.isTextblock) {
      return true;
    }
    const content = node.textContent;
    for (
      let index = content.indexOf(text);
      index !== -1;
      index = content.indexOf(text, index + 1)
    ) {
      if (seen === occurrence) {
        found = position + 1 + index;
        return false;
      }
      seen += 1;
    }
    return false;
  });
  return found;
}

// Counts occurrences of text inside text blocks that start before `end`.
function textOccurrences(
  doc: ProseMirrorNode,
  text: string,
  end: number,
): number {
  let count = 0;
  doc.descendants((node, position) => {
    if (position >= end) {
      return false;
    }
    if (!node.isTextblock) {
      return true;
    }
    const content = node.textContent;
    for (
      let index = content.indexOf(text);
      index !== -1 && position + 1 + index < end;
      index = content.indexOf(text, index + 1)
    ) {
      count += 1;
    }
    return false;
  });
  return count;
}

function nthIndex(source: string, text: string, occurrence: number): number {
  let index = source.indexOf(text);
  for (let seen = 0; index !== -1 && seen < occurrence; seen += 1) {
    index = source.indexOf(text, index + 1);
  }
  return index;
}

// Empty blocks have no text to look up, and their serialized form varies
// (blank lines or `&nbsp;`). Anchor them to the end of the nearest earlier
// text block instead.
function previousTextEnd(
  doc: ProseMirrorNode,
  position: number,
): { end: number; empties: number } | null {
  let found: { end: number } | null = null;
  let empties = 0;
  doc.nodesBetween(0, position, (node, start) => {
    if (!node.isTextblock) {
      return true;
    }
    if (start + node.nodeSize > position) {
      return false;
    }
    if (node.textContent.trim()) {
      found = { end: start + node.nodeSize - 1 };
      empties = 0;
    } else {
      empties += 1;
    }
    return false;
  });
  // The callback's assignment is invisible to narrowing here.
  const last = found as { end: number } | null;
  return last ? { end: last.end, empties } : null;
}

/** Maps a rich-text document position to an offset in its Markdown source. */
export function sourceOffset(
  doc: ProseMirrorNode,
  markdown: string,
  position: number,
): number {
  const found = probeSourceOffset(doc, markdown, position);
  if (found !== null) {
    return found;
  }
  const anchor = previousTextEnd(doc, position);
  if (!anchor) {
    return 0;
  }
  const anchorOffset = probeSourceOffset(doc, markdown, anchor.end);
  if (anchorOffset !== null) {
    // Step onto the blank lines after the anchor's line, one per empty block.
    let offset = markdown.indexOf("\n", anchorOffset);
    if (offset === -1) {
      return markdown.length;
    }
    for (
      let step = 0;
      step < anchor.empties + 2 && markdown[offset] === "\n";
      step += 1
    ) {
      offset += 1;
    }
    return offset;
  }
  const ratio = position / Math.max(1, doc.content.size);
  return Math.round(ratio * markdown.length);
}

function probeSourceOffset(
  doc: ProseMirrorNode,
  markdown: string,
  position: number,
): number | null {
  const $position = doc.resolve(position);
  const block = $position.parent;
  if (block.isTextblock) {
    const before = block.textBetween(0, $position.parentOffset);
    const after = block.textBetween($position.parentOffset, block.content.size);
    for (const length of PROBE_LENGTHS) {
      const forward = head(after, length);
      if (forward.trim()) {
        const index = nthIndex(
          markdown,
          forward,
          textOccurrences(doc, forward, position),
        );
        if (index !== -1) {
          return index;
        }
      }
      const backward = tail(before, length);
      if (backward.trim()) {
        const index = nthIndex(
          markdown,
          backward,
          textOccurrences(doc, backward, position - backward.length),
        );
        if (index !== -1) {
          return index + backward.length;
        }
      }
    }
  }
  return null;
}

/** Maps an offset in Markdown source to a rich-text document position. */
export function documentPosition(
  doc: ProseMirrorNode,
  markdown: string,
  offset: number,
): number {
  const found = probeDocumentPosition(doc, markdown, offset);
  if (found !== null) {
    return found;
  }
  // A line without matching text (a blank line or `&nbsp;`): anchor to the
  // nearest line with text before it, or else after it, and place the cursor
  // in the text block next to that anchor.
  const lineStart = markdown.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = markdown.indexOf("\n", offset);
  const before = markdown.slice(0, lineStart).trimEnd();
  if (!before) {
    return firstTextblockAfter(doc, 0) ?? 0;
  }
  const previousStart = before.lastIndexOf("\n") + 1;
  for (const anchorOffset of [
    before.length,
    previousStart +
      (before.slice(previousStart).length -
        before.slice(previousStart).trimStart().length),
  ]) {
    const anchor = probeDocumentPosition(doc, markdown, anchorOffset);
    if (anchor === null) {
      continue;
    }
    // Blank lines inside a code block are part of its text.
    const $anchor = doc.resolve(anchor);
    if ($anchor.parent.type.spec.code) {
      const gap = markdown.slice(anchorOffset, offset);
      const end = $anchor.parentOffset + gap.length;
      if (
        end <= $anchor.parent.content.size &&
        $anchor.parent.textBetween($anchor.parentOffset, end) === gap
      ) {
        return anchor + gap.length;
      }
    }
    return firstTextblockAfter(doc, anchor) ?? anchor;
  }
  if (lineEnd !== -1) {
    const rest = markdown.slice(lineEnd);
    const nextStart = lineEnd + (rest.length - rest.trimStart().length);
    const nextEnd = markdown.indexOf("\n", nextStart);
    for (const anchorOffset of [
      nextStart,
      nextEnd === -1 ? markdown.length : nextEnd,
    ]) {
      const anchor = probeDocumentPosition(doc, markdown, anchorOffset);
      if (anchor !== null) {
        return lastTextblockBefore(doc, anchor) ?? anchor;
      }
    }
  }
  const ratio = offset / Math.max(1, markdown.length);
  return Math.round(ratio * doc.content.size);
}

function lastTextblockBefore(
  doc: ProseMirrorNode,
  position: number,
): number | null {
  let found: number | null = null;
  doc.nodesBetween(0, position, (node, start) => {
    if (!node.isTextblock) {
      return true;
    }
    if (start + node.nodeSize <= position) {
      found = start + 1;
    }
    return false;
  });
  return found;
}

function firstTextblockAfter(
  doc: ProseMirrorNode,
  position: number,
): number | null {
  let found: number | null = null;
  doc.descendants((node, start) => {
    if (found !== null) {
      return false;
    }
    if (!node.isTextblock) {
      return true;
    }
    if (start + 1 > position) {
      found = start + 1;
    }
    return false;
  });
  return found;
}

function probeDocumentPosition(
  doc: ProseMirrorNode,
  markdown: string,
  offset: number,
): number | null {
  const lineStart = markdown.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = markdown.indexOf("\n", offset);
  const before = markdown.slice(lineStart, offset);
  const after = markdown.slice(offset, lineEnd === -1 ? undefined : lineEnd);
  for (const length of PROBE_LENGTHS) {
    const forward = head(after, length);
    if (forward.trim()) {
      const position = textPosition(
        doc,
        forward,
        count_occurrences(markdown, forward, offset),
      );
      if (position !== null) {
        return position;
      }
    }
    const backward = tail(before, length);
    if (backward.trim()) {
      const position = textPosition(
        doc,
        backward,
        count_occurrences(markdown, backward, offset - backward.length),
      );
      if (position !== null) {
        return position + backward.length;
      }
    }
  }
  return null;
}
