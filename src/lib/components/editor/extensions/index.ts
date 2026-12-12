import { EditorImageExtension } from "./image";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";
import { isInTable, selectedRect } from "@tiptap/pm/tables";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Markdown } from "@tiptap/markdown";
import { Extension, InputRule, Mark, type NodeConfig } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { CodeHighlight } from "./code-highlight";
import { CodeScroll } from "./code-scroll";
import { MathInline, MathBlock, withMathMarks } from "./math";
import { CardReference, type CardReferenceSuggestion } from "./card-reference";
import {
  FootnoteDefinition,
  FootnoteReference,
  RawHtmlBlock,
  RawHtmlInline,
} from "./raw-markdown";
import {
  lineStart,
  markdownDestination,
  markdownTitle,
} from "./markdown-syntax";
import CheckIcon from "@lucide/svelte/icons/check";
import { mount, unmount } from "svelte";
import { m } from "#lib/paraglide/messages.js";

const StyledTaskItem = TaskItem.extend({
  addOptions() {
    return {
      ...this.parent!(),
      // The default label repeats the item text, so it changes on every
      // keystroke.
      a11y: { checkboxLabel: () => m.editor_task_item_checkbox() },
    };
  },
  addInputRules() {
    return [
      // Typing `- [ ] ` first turns `- ` into a bullet item; convert that item
      // instead of nesting a task list inside it.
      new InputRule({
        find: /^\s*\[([ xX])?\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const $from = state.doc.resolve(range.from);
          if (
            $from.depth < 2 ||
            $from.node(-1).type.name !== "listItem" ||
            $from.node(-2).type.name !== "bulletList" ||
            $from.index(-1) !== 0
          ) {
            return null;
          }
          // Lifting must come first: ProseMirror checks its result against
          // every mapping step already in the transaction.
          chain()
            .liftListItem("listItem")
            .toggleTaskList()
            .command(({ tr }) => {
              tr.delete(tr.mapping.map(range.from), tr.mapping.map(range.to));
              return true;
            })
            .updateAttributes(this.name, {
              checked: match[1]?.toLowerCase() === "x",
            })
            .run();
        },
      }),
      ...this.parent!(),
    ];
  },
  addNodeView() {
    const createView = this.parent!()!;
    return (props) => {
      const view = createView(props);
      // Tiptap mirrors the label into a visually hidden span before the item
      // text. Windows IMEs count that text when restoring the caret, so text
      // there misplaces typed characters; the input keeps its aria-label.
      view.dom.querySelector("label > span")?.remove();
      const icon = mount(CheckIcon, {
        target: view.dom.querySelector("label")!,
        props: { class: "task-item-check" },
      });
      return {
        ...view,
        destroy: () => {
          void unmount(icon);
          view.destroy?.();
        },
      };
    };
  },
});

// Tiptap writes link destinations and titles as they are, so a space,
// unbalanced parenthesis or quote breaks the link when it is parsed again.
const MarkdownLink = Link.extend({
  renderMarkdown: (node, helpers) => {
    const text = helpers.renderChildren(node);
    const href = markdownDestination(String(node.attrs?.href ?? ""));
    const title = node.attrs?.title
      ? ` ${markdownTitle(node.attrs.title)}`
      : "";
    return `[${text}](${href}${title})`;
  },
});

const taskListTokenizer = TaskList.config.markdownTokenizer!;
const LineStartTaskList = TaskList.extend({
  markdownTokenizer: {
    ...taskListTokenizer,
    start: lineStart(/[ \t]*[-+*][ \t]+\[[ xX]\][ \t]+/),
  },
});

// Tiptap always fences code with three backticks, which a line of three
// backticks in the code would close early.
const renderFencedCode: NonNullable<NodeConfig["renderMarkdown"]> = (
  node,
  helpers,
) => {
  const language = String(node.attrs?.language ?? "");
  const code = node.content ? helpers.renderChildren(node.content) : "";
  const longest = (code.match(/`+/g) ?? []).reduce(
    (max, run) => Math.max(max, run.length),
    2,
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${code}\n${fence}`;
};

// GFM table cells hold one line of inline content; block content would be
// flattened into raw `<br>` HTML that the Markdown preview strips.
const InlineTableCell = TableCell.extend({ content: "paragraph" });
const InlineTableHeader = TableHeader.extend({ content: "paragraph" });

// Images are inline so they can sit in text. A paragraph holding only an image
// would otherwise be parsed into a bare image at block level, which an inline
// image cannot occupy; keep it inside its paragraph.
const IMAGE_PARAGRAPH =
  /^ {0,3}!\[(?:\\.|[^\]\\\n])*\]\((?:<(?:\\.|[^\n<>\\])*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)[ \t]*(?:\n[ \t]*(?:\n|$)|$)/;

const ImageParagraph = Extension.create({
  name: "imageParagraph",
  markdownTokenizer: {
    name: "imageParagraph",
    level: "block",
    // Only at the start of a block, never interrupting a paragraph.
    start: () => -1,
    tokenize(source, _tokens, helper) {
      const match = IMAGE_PARAGRAPH.exec(source);
      return match
        ? {
            type: "imageParagraph",
            raw: match[0],
            tokens: helper.inlineTokens(match[0].trim()),
          }
        : undefined;
    },
  },
  parseMarkdown: (token, helpers) =>
    helpers.createNode(
      "paragraph",
      undefined,
      helpers.parseInline(token.tokens ?? []),
    ),
});

export type ColumnAlign = "left" | "center" | "right" | null;

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    columnAlign: {
      /** Aligns every cell in the selected columns, as GFM stores it. */
      setColumnAlign: (align: ColumnAlign) => ReturnType;
    };
  }
}

const AlignedTable = Table.extend({
  // Tiptap pads the table with newlines, which adds blank lines around it
  // when blocks are joined.
  renderMarkdown(node, helpers, context) {
    return String(this.parent?.(node, helpers, context) ?? "").replace(
      /^\n+|\n+$/g,
      "",
    );
  },
  addCommands() {
    return {
      ...this.parent?.(),
      setColumnAlign:
        (align) =>
        ({ state, tr, dispatch }) => {
          if (!isInTable(state)) {
            return false;
          }
          if (dispatch) {
            const { map, table, tableStart, left, right } = selectedRect(state);
            for (const position of new Set(
              map.cellsInRect({ left, right, top: 0, bottom: map.height }),
            )) {
              const cell = table.nodeAt(position)!;
              tr.setNodeMarkup(tableStart + position, null, {
                ...cell.attrs,
                align,
              });
            }
          }
          return true;
        },
    };
  },
});

// Backspace right after a Markdown shortcut would turn the result back into
// its typed syntax (`**bold**` reappears as literal asterisks) instead of
// deleting. Forget the shortcut so Backspace deletes; Undo still reverts it.
const BACKSPACE_KEYS = [
  "Backspace",
  "Mod-Backspace",
  "Shift-Backspace",
  "Alt-Backspace",
  "Ctrl-h",
];

export const DeleteAfterInputRule = Extension.create({
  name: "deleteAfterInputRule",
  priority: 1000,
  addKeyboardShortcuts() {
    const forgetInputRule = () => {
      const { state, view } = this.editor;
      if (
        state.plugins.some(
          (plugin) => plugin.spec.isInputRules && plugin.getState(state),
        )
      ) {
        view.dispatch(
          state.tr.setSelection(state.selection).setMeta("addToHistory", false),
        );
      }
      return false;
    };
    return Object.fromEntries(
      BACKSPACE_KEYS.map((key) => [key, forgetInputRule]),
    );
  },
});

// Tiptap's ordered list tokenizer nests by indentation alone, so in
// `1. a` / `   - b` / `     1. c` it lifts `c` out of `b`. Marked's CommonMark
// list parsing, which the Markdown preview matches, handles ordered lists.
const COMMONMARK_ORDERED_LIST = {
  name: "orderedList",
  level: "block" as const,
  start: () => -1,
  tokenize: () => undefined,
};

// Tiptap builds ordered items from the raw text of Marked's item tokens, which
// keeps escapes such as `\_` as literal backslashes; each save then escapes
// them again. Parse items through the list item extension, as bullet lists do.
const parseCommonMarkOrderedList: NonNullable<NodeConfig["parseMarkdown"]> = (
  token,
  helpers,
) => {
  if (token.type !== "list" || !token.ordered) {
    return [];
  }
  const start = Number(token.start) || 1;
  return {
    type: "orderedList",
    ...(start === 1 ? {} : { attrs: { start } }),
    content: token.items ? helpers.parseChildren(token.items) : [],
  };
};

export function createEditorExtensions(
  placeholder: string | (() => string) = "",
  cardReferenceSuggestion: CardReferenceSuggestion | null = null,
) {
  return [
    DeleteAfterInputRule,
    StarterKit.extend({
      addExtensions() {
        return this.parent!().map((extension) =>
          extension instanceof Mark
            ? withMathMarks(extension)
            : extension.name === "orderedList"
              ? extension.extend({
                  markdownTokenizer: COMMONMARK_ORDERED_LIST,
                  parseMarkdown: parseCommonMarkOrderedList,
                })
              : extension.name === "codeBlock"
                ? extension.extend({ renderMarkdown: renderFencedCode })
                : extension,
        );
      },
    }).configure({
      link: false,
    }),
    CodeHighlight,
    CodeScroll,
    MathInline,
    MathBlock,
    CardReference.configure({ suggestion: cardReferenceSuggestion }),
    EditorImageExtension.configure({ inline: true }),
    ImageParagraph,
    RawHtmlInline,
    RawHtmlBlock,
    FootnoteReference,
    FootnoteDefinition,
    AlignedTable,
    TableRow,
    InlineTableCell,
    InlineTableHeader,
    LineStartTaskList,
    StyledTaskItem.configure({
      nested: true,
      HTMLAttributes: { "data-type": "taskItem" },
    }),
    withMathMarks(MarkdownLink).configure({
      autolink: true,
      linkOnPaste: true,
      markdownLinks: true,
      openOnClick: false,
    }),
    Placeholder.configure({
      placeholder:
        typeof placeholder === "function" ? () => placeholder() : placeholder,
    }),
    Markdown.configure({ markedOptions: { gfm: true } }),
  ];
}
