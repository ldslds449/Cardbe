import { describe, expect, it } from "vite-plus/test";
import { Editor } from "@tiptap/core";

import { createEditorExtensions } from "./extensions";
import { documentPosition, sourceOffset } from "./source-position";
import { serializeMarkdown } from "./serialization/markdown";

const markdown = [
  "# 任務說明",
  "",
  "Repeat this line.",
  "",
  "A **bold** word and `code` in 中文🚀 text.",
  "",
  "- first item",
  "- second item",
  "",
  "Repeat this line.",
  "",
  "```ts",
  "const answer = 42;",
  "```",
].join("\n");

function withEditor(run: (editor: Editor) => void) {
  const editor = new Editor({
    element: null,
    extensions: createEditorExtensions(),
    content: markdown,
    contentType: "markdown",
  });
  try {
    run(editor);
  } finally {
    editor.destroy();
  }
}

describe("source positions", () => {
  it.each([
    ["inside a heading", "任務", 0],
    ["in the second of repeated lines", "this line.", 1],
    ["after formatted text", " word and", 0],
    ["after emoji", " text.", 0],
    ["in a list item", "ond item", 0],
    ["inside a code block", "answer", 0],
  ])("maps the cursor %s both ways", (_name, text, skip) => {
    let offset = markdown.indexOf(text);
    for (let index = 0; index < skip; index += 1) {
      offset = markdown.indexOf(text, offset + 1);
    }
    withEditor((editor) => {
      const { doc } = editor.state;
      const position = documentPosition(doc, markdown, offset);
      expect(doc.textBetween(position, position + text.length)).toBe(text);
      expect(sourceOffset(doc, markdown, position)).toBe(offset);
    });
  });

  it("keeps the cursor near an empty paragraph in a long document", () => {
    const filler = Array.from({ length: 40 }, (_, i) => `Line ${i}.`);
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: {
        type: "doc",
        content: [
          // Links make the Markdown much longer than the document text, so a
          // proportional estimate lands far from the empty paragraph.
          ...filler.map((text, index) => ({
            type: "paragraph",
            content: [
              {
                type: "text",
                text,
                marks: [
                  {
                    type: "link",
                    attrs: {
                      href: `https://example.com/${"long-path/".repeat(8)}${index}`,
                    },
                  },
                ],
              },
            ],
          })),
          { type: "paragraph" },
          { type: "paragraph", content: [{ type: "text", text: "After" }] },
          ...filler.map((text) => ({
            type: "paragraph",
            content: [{ type: "text", text: `${text} tail` }],
          })),
        ],
      },
    });
    try {
      const { doc } = editor.state;
      const source = serializeMarkdown(editor);
      let empty = 0;
      doc.forEach((node, offset) => {
        if (!node.content.size && !empty) {
          empty = offset + 1;
        }
      });
      const offset = sourceOffset(doc, source, empty);
      // The blank line between `Line 39.` and `After`.
      expect(source.slice(0, offset).trimEnd()).toMatch(/\/39\)$/);
      expect(source.slice(offset).trimStart().startsWith("After")).toBe(true);
      expect(documentPosition(doc, source, offset)).toBe(empty);
    } finally {
      editor.destroy();
    }
  });

  it("keeps the cursor on a blank line inside a code block", () => {
    const source = "```js\nfoo()\n\nbar()\n```\n\nNext para";
    const editor = new Editor({
      element: null,
      extensions: createEditorExtensions(),
      content: source,
      contentType: "markdown",
    });
    try {
      const { doc } = editor.state;
      const position = documentPosition(doc, source, source.indexOf("\nbar"));
      expect(doc.resolve(position).parent.type.name).toBe("codeBlock");
      expect(doc.textBetween(position - 6, position)).toBe("foo()\n");
      expect(doc.textBetween(position, position + 4)).toBe("\nbar");
    } finally {
      editor.destroy();
    }
  });

  it("maps the end of a text block to the end of its line", () => {
    const offset = markdown.indexOf("\n\n- first");
    withEditor((editor) => {
      const { doc } = editor.state;
      const position = documentPosition(doc, markdown, offset);
      expect(doc.textBetween(position - 5, position)).toBe("text.");
      expect(sourceOffset(doc, markdown, position)).toBe(offset);
    });
  });
});
