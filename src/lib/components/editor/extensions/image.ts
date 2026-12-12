import Image, { inputRegex } from "@tiptap/extension-image";
import { InputRule } from "@tiptap/core";
import { mount, unmount } from "svelte";
import EditorImage from "../editor-image.svelte";
import {
  markdownAltText,
  markdownDestination,
  markdownTitle,
} from "./markdown-syntax";

export const EditorImageExtension = Image.extend({
  // Tiptap writes the alt text and source as they are, so brackets in the alt
  // or spaces in the source break the image when it is parsed again.
  renderMarkdown: (node) => {
    const alt = markdownAltText(String(node.attrs?.alt ?? ""));
    const src = markdownDestination(String(node.attrs?.src ?? ""));
    const title = node.attrs?.title
      ? ` ${markdownTitle(node.attrs.title)}`
      : "";
    return `![${alt}](${src}${title})`;
  },
  addInputRules() {
    return [
      // Tiptap's node input rule inserts the typed `)` again after typing
      // already inserted it, leaving a stray `)` after the image.
      new InputRule({
        find: inputRegex,
        handler: ({ state, range, match }) => {
          const [, image, alt, src, title] = match;
          state.tr.replaceWith(
            range.to - image.length,
            range.to,
            this.type.create({ src, alt, title }),
          );
        },
      }),
    ];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.className = "editor-image";
      const component = mount(EditorImage, { target: dom, props: node.attrs });
      return {
        dom,
        ignoreMutation: () => true,
        destroy: () => {
          void unmount(component);
        },
      };
    };
  },
});
