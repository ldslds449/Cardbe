// Helpers that keep editor content intact when it is written as Markdown and
// parsed again.

/**
 * A block tokenizer `start` that only matches at the beginning of a line.
 * Marked calls `start` on a paragraph without its first character to find
 * where another block interrupts it, so a match at the very beginning of that
 * text is mid-line: `` `$$x` `` would otherwise end the paragraph after the
 * backtick. The block's own `tokenize` still runs at the start of a block.
 */
export function lineStart(pattern: RegExp) {
  const afterNewline = new RegExp(`\\n(?=${pattern.source})`);
  return (source: string) => {
    const match = afterNewline.exec(source);
    return match ? match.index + 1 : -1;
  };
}

// Backslash escapes and entities apply inside link destinations and titles.
const ESCAPABLE_BACKSLASH = /\\(?=[!-/:-@[-`{-~])/g;
const ENTITY_LIKE = /&(?=#?[0-9A-Za-z]+;)/g;

function hasBalancedParentheses(url: string) {
  let depth = 0;
  for (const character of url) {
    if (character === "(") {
      depth += 1;
    } else if (character === ")" && --depth < 0) {
      return false;
    }
  }
  return depth === 0;
}

/** A link or image destination that parses back to `url`. */
export function markdownDestination(url: string) {
  const escaped = url.replace(ENTITY_LIKE, "\\&");
  // Spaces, angle brackets and unbalanced parentheses need the `<…>` form.
  if (url === "" || /[\s<>]/.test(url) || !hasBalancedParentheses(url)) {
    return `<${escaped.replace(/[<>\\]/g, "\\$&")}>`;
  }
  return escaped.replace(ESCAPABLE_BACKSLASH, "\\\\");
}

/** A quoted link or image title that parses back to `title`. */
export function markdownTitle(title: string) {
  return `"${title.replace(/["\\]/g, "\\$&").replace(ENTITY_LIKE, "\\&")}"`;
}

/** Image alt text, whose brackets would otherwise end the alt early. */
export function markdownAltText(alt: string) {
  return alt.replace(/[[\]\\]/g, "\\$&").replace(ENTITY_LIKE, "\\&");
}
