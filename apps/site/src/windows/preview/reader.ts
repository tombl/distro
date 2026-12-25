// SPDX-License-Identifier: MIT
import { Compartment, EditorState, RangeSet } from "@codemirror/state";
import type { RecordLines } from "../lib/table.js";
import {
  Decoration,
  EditorView,
  GutterMarker,
  gutterLineClass,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { gotoLine, searchKeymap } from "@codemirror/search";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { command } from "../commands.js";
import { builtins, fence_language, source } from "../lib/source.js";

// Keep native copy, selection and links. A rendered page needs no editor per block.
export function highlight(doc: DocumentFragment) {
  for (const block of doc.querySelectorAll("pre > code[class]")) {
    const name = [...block.classList].find((c) => c.startsWith("language-"));
    const text = block.textContent;
    if (!name || !text || text.length > 65536) continue;
    const lang = fence_language(name.slice("language-".length));
    if (!lang) continue;
    const out = document.createDocumentFragment();
    highlightCode(
      text,
      lang.parser.parse(text),
      [classHighlighter, builtins],
      (part, classes) => {
        if (!classes) return out.append(part);
        const span = document.createElement("span");
        span.className = classes;
        span.textContent = part;
        out.append(span);
      },
      () => out.append("\n"),
    );
    block.replaceChildren(out);
  }
}

const record_marker = new (class extends GutterMarker {
  override elementClass = "record";
})();

export function reader(
  parent: HTMLElement,
  text: string,
  ext: string,
  wrapped: boolean,
  find: HTMLButtonElement,
) {
  const highlight = new Compartment();
  const wrap = new Compartment();
  const view = new EditorView({
    parent,
    doc: text,
    extensions: [
      source(document.title, ext, find),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({ tabindex: "0", "aria-readonly": "true" }),
      lineNumbers(),
      highlight.of([]),
      keymap.of(searchKeymap),
      wrap.of(wrapped ? EditorView.lineWrapping : []),
    ],
  });
  command(view.dom, {
    label: "Go to line",
    shortcut: /Mac|iPhone|iPad/.test(navigator.platform) ? "Command+Option+G" : "Ctrl+Alt+G",
    enabled: () => !view.dom.querySelector(".cm-goto-line"),
    run: () => gotoLine(view),
  });
  return {
    destroy: () => view.destroy(),
    focus: () => view.focus(),
    reveal(range?: RecordLines) {
      if (!range) {
        view.dispatch({ effects: highlight.reconfigure([]) });
        return;
      }
      const { doc } = view.state;
      const from = doc.line(range.first).from;
      const mark = Decoration.line({ class: "record" });
      const decorations = [];
      for (let line = range.first; line <= range.last; line++)
        decorations.push(mark.range(doc.line(line).from));
      view.dispatch({
        effects: [
          highlight.reconfigure([
            EditorView.decorations.of(Decoration.set(decorations)),
            gutterLineClass.of(RangeSet.of(decorations.map((d) => record_marker.range(d.from)))),
          ]),
          EditorView.scrollIntoView(from, { y: "center" }),
        ],
      });
    },
    wrap(enabled: boolean) {
      view.dispatch({ effects: wrap.reconfigure(enabled ? EditorView.lineWrapping : []) });
    },
  };
}
