import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { Editor, type JSONContent } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";

import { createEditorExtensions } from "../extensions";
import { codeLanguages } from "../extensions/code-highlight";
import {
  markdownInsertionContent,
  serializeDocument,
  serializeMarkdown,
} from "./markdown";

/** Stops a detached POSIX process group and waits until every member exits. */
async function stopProcessGroup(child: ChildProcess) {
  const group = -child.pid!;
  const alive = () => {
    try {
      process.kill(group, 0);
      return true;
    } catch {
      return false;
    }
  };
  const mainExited =
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((resolve) => child.once("exit", () => resolve()));
  if (alive()) {
    process.kill(group, "SIGTERM");
  }
  await mainExited;
  for (let waited = 0; alive(); waited += 100) {
    if (waited === 5_000) {
      process.kill(group, "SIGKILL");
    }
    if (waited >= 10_000) {
      throw new Error("Browser processes did not exit");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Removes a browser profile. Windows can keep its files locked for a while
 * after Chromium is killed; a leftover temporary directory is not a failure.
 */
async function removeProfile(profile: string) {
  try {
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (
      process.platform !== "win32" ||
      !["EBUSY", "ENOTEMPTY", "EPERM"].includes(code)
    ) {
      throw error;
    }
    console.warn(`Could not remove the browser profile (${code}): ${profile}`);
  }
}

const markdown = [
  "# Heading",
  "",
  "A **bold** and _italic_ ~~struck~~ [link](https://example.com) with `code`.",
  "",
  "- bullet",
  "- [x] done",
  "",
  "1. ordered",
  "",
  "> quote",
  "",
  "```rust",
  "fn main() {",
  '    println!("hello");',
  "}",
  "```",
  "",
  "---",
].join("\n");

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) {
    editor.destroy();
  }
});

describe("Markdown editor serialization", () => {
  it("keeps user text resembling formula placeholders", () => {
    const source = "Literal \uE0010\uE002 and $x$";
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    expect(serializeMarkdown(editor)).toBe(source);
  });
  it.each(["inlineMath", "blockMath"])(
    "keeps dollar characters entered in a %s formula",
    (type) => {
      const editor = new Editor({
        element: null,
        extensions: createEditorExtensions(),
        content: { type: "doc", content: [{ type: "paragraph" }] },
      });
      editors.push(editor);
      const formula = { type, attrs: { latex: "\\$ + $$" } };
      editor.commands.setContent({
        type: "doc",
        content:
          type === "inlineMath"
            ? [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Before " }, formula],
                },
              ]
            : [formula],
      });
      const reloaded = new Editor({
        element: null,
        extensions: createEditorExtensions(),
        content: serializeMarkdown(editor),
        contentType: "markdown",
      });
      editors.push(reloaded);
      const content = reloaded.getJSON().content?.[0];
      expect(
        type === "inlineMath" ? content?.content?.[1] : content,
      ).toMatchObject(formula);
      expect(serializeMarkdown(reloaded)).toBe(serializeMarkdown(editor));
    },
  );
  it.each([
    "Inline $$x^2$$ and $y$",
    "Inline $$a$b$$",
    "Inline $a\nb$",
    "**Bold $x^2$** and [formula $y$](https://example.com)",
    "# Heading $x^2$",
    "- Formula $x^2$\n- Next",
  ])("keeps formula syntax stable: %s", (source) => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    expect(serializeMarkdown(editor)).toBe(source);
    const reloaded = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: serializeMarkdown(editor),
      contentType: "markdown",
    });
    editors.push(reloaded);
    expect(reloaded.getJSON()).toEqual(editor.getJSON());
  });
  it("preserves formulas and Mermaid after editing surrounding text", () => {
    const source =
      "公式 $x^2$ 😀\n\n$$\n\\begin{aligned}\na &= b \\\\\n c &= d\n\\end{aligned}\n$$\n\n```mermaid\nflowchart LR\n A[開始] --> B[完成]\n```";
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    expect(editor.getJSON().content?.map((node) => node.type)).toEqual([
      "paragraph",
      "blockMath",
      "codeBlock",
    ]);
    expect(serializeMarkdown(editor)).toBe(source);
    editor.commands.insertContentAt(1, { type: "text", text: "Edited " });
    expect(serializeMarkdown(editor)).toBe(`Edited ${source}`);
    const reloaded = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: serializeMarkdown(editor),
      contentType: "markdown",
    });
    editors.push(reloaded);
    expect(reloaded.getJSON()).toEqual(editor.getJSON());
  });

  it("keeps literal dollars escaped outside formulas and code", () => {
    const source = "\\$literal\\$ and `$code$`\n\n```text\n$code$\n```";
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    expect(serializeMarkdown(editor)).toBe(source);
    expect(
      editor
        .getJSON()
        .content?.[0]?.content?.every((node) => node.type === "text"),
    ).toBe(true);
  });

  it("accepts link destinations without requiring an absolute URL", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "Selected text",
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.setTextSelection({ from: 1, to: 14 });
    for (const href of [
      "example.com",
      "../notes",
      "#section",
      "mailto:hello@example.com",
    ]) {
      expect(editor.chain().setLink({ href }).run()).toBe(true);
      expect(editor.getAttributes("link").href).toBe(href);
    }
  });

  it("rejects unsafe URLs without changing the selected text", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "Selected text",
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.setTextSelection({ from: 1, to: 14 });
    expect(editor.chain().setLink({ href: "javascript:alert(1)" }).run()).toBe(
      false,
    );
    expect(serializeMarkdown(editor)).toBe("Selected text");
  });

  it("adds a link to the saved selection after focus moves to the URL dialog", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "Selected text and other text.",
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.setTextSelection({ from: 1, to: 14 });
    const selection = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };
    editor.commands.setTextSelection(20);
    editor
      .chain()
      .setTextSelection(selection)
      .setLink({ href: "https://example.com" })
      .run();
    expect(serializeMarkdown(editor)).toBe(
      "[Selected text](https://example.com) and other text.",
    );
    editor.commands.unsetLink();
    expect(serializeMarkdown(editor)).toBe("Selected text and other text.");
  });

  it("serializes a changed code language without changing the code", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "```javascript\nconst value = 1;\n```",
      contentType: "markdown",
    });
    editors.push(editor);
    expect(codeLanguages).toContain("typescript");
    editor.commands.setTextSelection(1);
    editor.commands.updateAttributes("codeBlock", { language: "typescript" });
    expect(serializeMarkdown(editor)).toBe(
      "```typescript\nconst value = 1;\n```",
    );
  });
  it("imports and exports the supported Markdown blocks without losing language metadata", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: markdown,
      contentType: "markdown",
    });
    editors.push(editor);

    const document = editor.getJSON();
    expect(document.content?.map((node) => node.type)).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "taskList",
      "orderedList",
      "blockquote",
      "codeBlock",
      "horizontalRule",
    ]);
    expect(document.content?.[6]?.attrs?.language).toBe("rust");

    const output = serializeMarkdown(editor);
    expect(output).toContain("# Heading");
    expect(output).toContain("**bold**");
    expect(output).toContain("- [x] done");
    expect(output).toContain("```rust");
    expect(output).toContain('println!("hello");');
    expect(output).toContain("---");
  });

  it("round-trips GFM tables with alignment and inline formatting", () => {
    const source = [
      "| Name | Count | Note |",
      "| :--- | ---: | :---: |",
      "| **Alpha** | 1 | [link](https://example.com) |",
      "| Beta | 22 | `code` |",
    ].join("\n");
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    expect(editor.state.doc.firstChild?.type.name).toBe("table");
    const output = serializeMarkdown(editor);
    const reparsed = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: output,
      contentType: "markdown",
    });
    editors.push(reparsed);
    expect(reparsed.getJSON()).toEqual(editor.getJSON());
    expect(output).toContain("**Alpha**");
    expect(output).toContain("[link](https://example.com)");
    expect(output).toMatch(/\| :-+ \| -+: \| :-+: \|/);
  });

  it("inserts and edits tables as GFM Markdown", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "Intro",
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.setTextSelection(6);
    expect(
      editor
        .chain()
        .insertTable({ rows: 2, cols: 2, withHeaderRow: true })
        .run(),
    ).toBe(true);
    editor.commands.insertContent({ type: "text", text: "Head" });
    expect(editor.isActive("table")).toBe(true);
    expect(editor.chain().addColumnAfter().addRowAfter().run()).toBe(true);
    const lines = serializeMarkdown(editor)
      .split("\n")
      .filter((line) => line.startsWith("|"));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^\| Head +\| +\| +\|$/);
    expect(lines[1]).toMatch(/^\| -+ \| -+ \| -+ \|$/);
    expect(editor.chain().deleteTable().run()).toBe(true);
    expect(editor.isActive("table")).toBe(false);
  });

  it("aligns the whole column as GFM stores it", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "| A | B |\n| --- | :---: |\n| 1 | 2 |\n| 3 | 4 |",
      contentType: "markdown",
    });
    editors.push(editor);
    // Cursor in the body cell "3" of the first column.
    let position = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "3") {
        position = pos;
      }
    });
    editor.commands.setTextSelection(position);
    expect(editor.chain().setColumnAlign("right").run()).toBe(true);
    let lines = serializeMarkdown(editor).trim().split("\n");
    expect(lines[1]).toMatch(/^\| -+: \| :-+: \|$/);
    expect(editor.getAttributes("tableCell").align).toBe("right");

    expect(editor.chain().setColumnAlign(null).run()).toBe(true);
    lines = serializeMarkdown(editor).trim().split("\n");
    expect(lines[1]).toMatch(/^\| -+ \| :-+: \|$/);

    editor.commands.setTextSelection(editor.state.doc.content.size);
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "After" }],
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(editor.isActive("table")).toBe(false);
    expect(editor.can().setColumnAlign("left")).toBe(false);
  });

  it.each([
    ["block image", "![alt text](https://example.com/a.png)"],
    [
      "inline image with title",
      'See ![icon](https://example.com/i.png "Icon") here',
    ],
    ["footnotes", "Text with note[^1].\n\n[^1]: The note."],
    [
      "multi-line footnote",
      "Ref[^long]\n\n[^long]: First line\n  continued\n\n  Second paragraph",
    ],
    ["inline HTML", "before <b>bold</b> after<br/>"],
    ["HTML comment", "text <!-- hidden --> text"],
    ["HTML block", "<div>\nblock\n</div>"],
    ["escaped ordered list marker", "1\\. not a list"],
    ["escaped heading", "\\# not a heading"],
    ["escaped bullets", "\\- not a list\n\n\\+ not a list"],
    ["escaped marker after a line break", "first  \n2\\) not a list"],
    ["escaped setext underline", "text  \n\\---"],
  ])("preserves %s through an edit", (_, source) => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    expect(serializeMarkdown(editor).trim()).toBe(source);
    // Editing elsewhere re-serializes the whole document.
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "Edited" }],
    });
    expect(serializeMarkdown(editor).trim()).toBe(`${source}\n\nEdited`);
  });

  const text = (value: string, marks?: JSONContent["marks"]): JSONContent =>
    marks
      ? { type: "text", text: value, marks }
      : { type: "text", text: value };
  const paragraph = (...content: JSONContent[]): JSONContent => ({
    type: "paragraph",
    content,
  });
  const link = (href: string, title: string | null = null) => [
    { type: "link", attrs: { href, title } },
  ];
  const listItem = (...content: JSONContent[]): JSONContent => ({
    type: "listItem",
    content,
  });

  it.each<[string, JSONContent[], string]>([
    [
      "a link destination with spaces",
      [paragraph(text("file", link("file:///C:/My Docs/a.pdf")))],
      "[file](<file:///C:/My Docs/a.pdf>)",
    ],
    [
      "a link destination with an unbalanced parenthesis",
      [paragraph(text("x", link("https://example.com/a)b")))],
      "[x](<https://example.com/a)b>)",
    ],
    [
      "a link title with quotes",
      [paragraph(text("x", link("https://example.com", 'say "hi"')))],
      '[x](https://example.com "say \\"hi\\"")',
    ],
    [
      "an image with a bracket in its alt and a space in its source",
      [paragraph({ type: "image", attrs: { src: "a b.png", alt: "x]y" } })],
      "![x\\]y](<a b.png>)",
    ],
    [
      "inline code that starts like a task item",
      [paragraph(text("- [ ] t", [{ type: "code" }]))],
      "`- [ ] t`",
    ],
    [
      "inline code that starts like a footnote",
      [paragraph(text("[^1]: note", [{ type: "code" }]))],
      "`[^1]: note`",
    ],
    [
      "inline code that starts like a formula block",
      [paragraph(text("$$x", [{ type: "code" }]))],
      "`$$x`",
    ],
    [
      "a heading ending in #",
      [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [text("Issue #")],
        },
      ],
      "## Issue \\#",
    ],
    [
      "a code block containing a fence",
      [{ type: "codeBlock", content: [text("a\n```\nb")] }],
      "````\na\n```\nb\n````",
    ],
    [
      "an empty first bullet item",
      [
        {
          type: "bulletList",
          content: [listItem(paragraph()), listItem(paragraph(text("x")))],
        },
      ],
      "-\n- x",
    ],
    [
      "an empty first ordered item",
      [
        {
          type: "orderedList",
          content: [listItem(paragraph()), listItem(paragraph(text("x")))],
        },
      ],
      "1.\n2. x",
    ],
  ])("round-trips %s", (_, content, expected) => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: { type: "doc", content },
    });
    editors.push(editor);
    const markdown = serializeMarkdown(editor);
    expect(markdown).toBe(expected);
    const reloaded = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: markdown,
      contentType: "markdown",
    });
    editors.push(reloaded);
    expect(reloaded.getJSON()).toEqual(editor.getJSON());
    expect(serializeMarkdown(reloaded)).toBe(markdown);
  });

  it.each([
    "See https://example.com/a_b_c?x=1&y=*2* now.",
    "www.example.com/snake_case_path",
  ])("keeps the address of a bare URL in %s", (value) => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: { type: "doc", content: [paragraph(text(value))] },
    });
    editors.push(editor);
    const markdown = serializeMarkdown(editor);
    // GFM links the URL when it is parsed again; its text stays the same.
    expect(markdown).toBe(value);
    const reloaded = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: markdown,
      contentType: "markdown",
    });
    editors.push(reloaded);
    expect(reloaded.getText()).toBe(value);
    const hrefs: string[] = [];
    reloaded.state.doc.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === "link") {
          hrefs.push(String(mark.attrs.href));
        }
      }
    });
    expect(hrefs.every((href) => !href.includes("\\"))).toBe(true);
    expect(hrefs.length).toBeGreaterThan(0);
  });

  it("keeps ordinary text containing block characters unescaped", () => {
    const source = "Price 1. 2 - 3 # tag + 4";
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
    });
    expect(serializeMarkdown(editor).trim()).toBe(source);
  });

  it("does not treat autolinks as raw HTML", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "<https://example.com>",
      contentType: "markdown",
    });
    editors.push(editor);
    expect(editor.isActive("rawHtmlInline")).toBe(false);
    let hasLink = false;
    editor.state.doc.descendants((node) => {
      hasLink ||= node.marks.some((mark) => mark.type.name === "link");
    });
    expect(hasLink).toBe(true);
  });

  it("separates tables from neighboring blocks with one blank line", () => {
    const source = "Intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nEnd";
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.insertContentAt(1, { type: "text", text: "Edited " });
    const output = serializeMarkdown(editor);
    expect(output).toMatch(/^Edited Intro\n\n\| A +\| B +\|\n/);
    expect(output).toMatch(/\| 1 +\| 2 +\|\n\nEnd$/);
    expect(output).toBe(serializeDocument(editor));
  });

  it.each([
    ["ordered, bullet, ordered", "1. a\n   - b\n     1. c"],
    ["bullet, ordered, bullet", "- a\n  1. b\n     - c"],
    ["ordered, ordered", "1. a\n   1. b\n      1. c"],
  ])("keeps mixed nested lists nested (%s)", (_, source) => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    // `c` sits in the list inside `b`'s item, three lists deep.
    let depth = 0;
    editor.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "c") {
        const $position = editor.state.doc.resolve(position);
        for (let level = $position.depth; level > 0; level -= 1) {
          depth += $position.node(level).type.name.endsWith("List") ? 1 : 0;
        }
      }
    });
    expect(depth).toBe(3);
    expect(serializeMarkdown(editor)).toBe(source);
  });

  it("keeps ordered list starts and paragraph numbers", () => {
    for (const source of [
      "3. three\n4. four",
      "Call (216) 555-1234 today",
      "1. a\n\n   continued",
    ]) {
      const editor = new Editor({
        element: null,
        extensions: createEditorExtensions(),
        content: source,
        contentType: "markdown",
      });
      editors.push(editor);
      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: "paragraph",
        content: [{ type: "text", text: "Edited" }],
      });
      expect(serializeMarkdown(editor)).toBe(`${source}\n\nEdited`);
    }
  });

  it.each([
    ["1. snake_case", "1. snake\\_case"],
    ["3. a_b\n4. c\\*d", "3. a\\_b\n4. c\\*d"],
    ["- a\n  1. b_c\n     - d_e", "- a\n  1. b\\_c\n     - d\\_e"],
  ])(
    "does not add escapes to ordered list items on reload: %s",
    (source, saved) => {
      let markdown = source;
      for (let pass = 0; pass < 3; pass++) {
        const editor = new Editor({
          element: null,
          extensions: createEditorExtensions(),
          content: markdown,
          contentType: "markdown",
        });
        editors.push(editor);
        markdown = serializeMarkdown(editor);
        expect(markdown).toBe(saved);
      }
    },
  );

  it("keeps table cells to one line", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "| A |\n| --- |\n| B |",
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.setTextSelection(4);
    expect(editor.isActive("tableHeader")).toBe(true);
    editor.commands.splitBlock();
    expect(serializeMarkdown(editor)).not.toContain("<br>");
  });

  it("keeps an empty document editable", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    editors.push(editor);

    expect(editor.isEmpty).toBe(true);
    expect(serializeMarkdown(editor)).toBe("");
  });

  it("matches whole-document serialization while reusing unchanged blocks", () => {
    const source = [
      markdown,
      "&nbsp;",
      "&nbsp;",
      "3. third\n4. fourth",
      "| A | B |\n| :- | -: |\n| `x` | **y** |",
      "Price $5 and $x^2$ with \\[[brackets]] 1\\. not a list",
      "$$\nE = mc^2\n$$",
      "Text[^1] with <kbd>raw</kbd>\n\n[^1]: Footnote",
      "![image](https://example.com/a.png)",
      "[[Other card|task_12]] reference",
      "```mermaid\nflowchart TD\n  A --> B\n```",
    ].join("\n\n");
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    const check = () =>
      expect(serializeMarkdown(editor)).toBe(serializeDocument(editor));
    check();
    const blockStart = (index: number) => {
      let start = 0;
      editor.state.doc.forEach((_node, offset, position) => {
        if (position === index) {
          start = offset;
        }
      });
      return start;
    };
    const change = (apply: (tr: Transaction) => void) =>
      editor.commands.command(({ tr }) => {
        apply(tr);
        return true;
      });
    const paragraph = () => editor.schema.nodes.paragraph.create();
    const edits = [
      () => change((tr) => tr.insertText("typed ", blockStart(1) + 2)),
      () => change((tr) => tr.insert(blockStart(0), paragraph())),
      () =>
        change((tr) => tr.insert(blockStart(3), [paragraph(), paragraph()])),
      () => change((tr) => tr.split(blockStart(2) + 3)),
      () =>
        change((tr) => {
          const start = blockStart(4);
          tr.delete(start, start + tr.doc.child(4).nodeSize);
        }),
      () => change((tr) => tr.insertText("$y ", blockStart(6) + 1)),
    ];
    for (const edit of edits) {
      edit();
      check();
    }
  });

  it("preserves card references through Markdown serialization", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "See [[My card|task_123]] and [ordinary](https://example.com).",
      contentType: "markdown",
    });
    editors.push(editor);
    expect(editor.getJSON().content?.[0]?.content?.[1]).toMatchObject({
      type: "cardReference",
      attrs: { title: "My card", taskId: "task_123" },
    });
    expect(serializeMarkdown(editor)).toBe(
      "See [[My card|task_123]] and [ordinary](https://example.com).",
    );
  });
  it.each(["[待辦] 修正問題", "Closing ] bracket", "Repeated ]] brackets"])(
    "preserves brackets in a reference title through rich editing: %s",
    (title) => {
      const source = `Before [[${title}|task_123]] after`;
      const editor = new Editor({
        element: null,
        extensions: createEditorExtensions(),
        content: source,
        contentType: "markdown",
      });
      editors.push(editor);
      expect(editor.getJSON().content?.[0]?.content?.[1]).toMatchObject({
        type: "cardReference",
        attrs: { title, taskId: "task_123" },
      });
      expect(serializeMarkdown(editor)).toBe(source);
    },
  );

  it("inserts a card reference inline without splitting its paragraph", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: "Before [[ after",
      contentType: "markdown",
    });
    editors.push(editor);
    editor.commands.insertContentAt(
      { from: 8, to: 10 },
      markdownInsertionContent(editor, "[[Card|task_123]]"),
    );
    expect(editor.getJSON().content).toHaveLength(1);
    expect(serializeMarkdown(editor)).toBe("Before [[Card|task_123]] after");
  });
  it("keeps card reference syntax literal inside code", () => {
    const source = "`[[Card|task_123]]`\n\n```text\n[[Card|task_123]]\n```";
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    editors.push(editor);
    expect(editor.getJSON().content?.[0]?.content?.[0]?.type).toBe("text");
    expect(serializeMarkdown(editor)).toBe(source);
  });
  it("keeps multiple Markdown paragraphs as blocks when inserting", () => {
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    editors.push(editor);
    editor.commands.insertContentAt(
      1,
      markdownInsertionContent(editor, "First\n\nSecond"),
    );
    expect(serializeMarkdown(editor)).toBe("First\n\nSecond");
  });
});

it("blocks XSS in Markdown previews, clipboard content and public shares", async ({
  skip,
}) => {
  // Exercise the real browser DOM without adding a browser automation dependency.
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );

  const browserCandidates = process.env.CARDBE_TEST_BROWSER
    ? [process.env.CARDBE_TEST_BROWSER]
    : [
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/google-chrome",
      ];
  const browser = browserCandidates.find((candidate) => existsSync(candidate));
  if (!browser) {
    skip("No Chromium browser found; browser XSS checks were not run.");
    return;
  }

  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  const previousPort = process.env.CARDBE_DEV_PORT;
  process.env.CARDBE_DEV_PORT = String(port);
  const { createServer } = await import("vite-plus");
  type Report = { name: string; error?: string }[];
  let resolveResult!: (report: Report) => void;
  let rejectResult!: (error: unknown) => void;
  const result = new Promise<Report>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  const server = await createServer({
    root,
    server: { open: false, fs: { allow: [root] } },
    plugins: [
      {
        name: "xss-browser-tests",
        configureServer(vite) {
          vite.middlewares.use(async (request, response, next) => {
            if (request.url === "/__xss.html") {
              response.setHeader("Content-Type", "text/html");
              response.end(
                await vite.transformIndexHtml(
                  request.url,
                  readFileSync(
                    path.join(root, "scripts/test-fixtures/xss.html"),
                    "utf8",
                  ),
                ),
              );
            } else if (
              request.url === "/__xss_result" &&
              request.method === "POST"
            ) {
              let body = "";
              request.on("data", (chunk) => {
                body += chunk;
              });
              request.on("end", () => {
                response.end("ok");
                try {
                  resolveResult(JSON.parse(body));
                } catch (error) {
                  rejectResult(error);
                }
              });
            } else {
              next();
            }
          });
        },
      },
    ],
  });
  const profile = mkdtempSync(path.join(tmpdir(), "cardbe-xss-"));
  let child: ChildProcess | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await server.listen();
    timeout = setTimeout(
      () => rejectResult(new Error("XSS browser tests timed out")),
      150_000,
    );
    child = spawn(
      browser,
      [
        "--headless",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${profile}`,
        `http://127.0.0.1:${port}/__xss.html`,
      ],
      {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        // Own process group so cleanup can stop Chromium's helper processes,
        // which otherwise keep writing to the profile after the main process.
        detached: process.platform !== "win32",
      },
    );
    child.on("error", rejectResult);
    child.stderr!.on("data", (chunk) => process.stderr.write(chunk));
    child.on("exit", (code) =>
      rejectResult(
        new Error(`Browser exited before reporting results (${code})`),
      ),
    );
    const report = await result;
    for (const entry of report) {
      console.log(
        `${entry.error ? "FAIL" : "PASS"} ${entry.name}${entry.error ? `: ${entry.error}` : ""}`,
      );
    }
    assert(report.length === 7, "The browser must run every XSS scenario");
    assert(!report.some((entry) => entry.error), "XSS regression tests failed");
  } finally {
    clearTimeout(timeout);
    if (previousPort === undefined) {
      delete process.env.CARDBE_DEV_PORT;
    } else {
      process.env.CARDBE_DEV_PORT = previousPort;
    }
    if (child?.pid) {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } else {
        await stopProcessGroup(child);
      }
    }
    await server.close();
    // The only directory removed is the fresh temporary browser profile above.
    await removeProfile(profile);
  }
}, 220_000);
