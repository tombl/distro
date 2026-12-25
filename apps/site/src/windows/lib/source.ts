// SPDX-License-Identifier: MIT
import { EditorState } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { closeSearchPanel, openSearchPanel, searchPanelOpen } from "@codemirror/search";
import { source_language } from "./filetype.js";
import { LanguageSupport, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { classHighlighter, tagHighlighter, tags } from "@lezer/highlight";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { cpp } from "@codemirror/lang-cpp";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { sqlite } from "@codemirror/legacy-modes/mode/sql";

export const builtins = tagHighlighter([
  { tag: tags.standard(tags.variableName), class: "tok-builtin" },
]);

// A fence names a language, while the editor usually starts with a file extension.
export function fence_language(info: string) {
  const name = info.trim().split(/\s+/, 1)[0]!.toLowerCase();
  const aliases: Record<string, string> = {
    javascript: "js",
    typescript: "ts",
    python: "py",
    shell: "sh",
    "c++": "cpp",
  };
  return language(Object.hasOwn(aliases, name) ? aliases[name]! : name)?.language ?? null;
}

function language(ext: string): LanguageSupport | undefined {
  switch (source_language(ext)) {
    case "javascript":
      return javascript({ typescript: ext.includes("t"), jsx: ext.endsWith("x") });
    case "json":
      return json();
    case "html":
      return html();
    case "css":
      return css();
    case "markdown":
      return markdown({ codeLanguages: fence_language });
    case "py":
      return python();
    case "cpp":
      return cpp();
    case "diff":
      return new LanguageSupport(StreamLanguage.define(diff));
    case "sql":
      return new LanguageSupport(StreamLanguage.define(sqlite));
    case "shell":
      return new LanguageSupport(StreamLanguage.define(shell));
  }
}

export function source(name: string, ext: string, find: HTMLButtonElement) {
  return [
    language(ext) ?? [],
    // The button, Mod-F and Escape share one state.
    ViewPlugin.define((view) => {
      find.ariaPressed = "false";
      find.onclick = () => {
        if (searchPanelOpen(view.state)) closeSearchPanel(view);
        else openSearchPanel(view);
      };
      return {
        destroy() {
          find.onclick = null;
          find.ariaPressed = null;
        },
      };
    }),
    // The panel is mounted by the time update listeners run.
    EditorView.updateListener.of(({ state, startState, view }) => {
      const open = searchPanelOpen(state);
      if (open === searchPanelOpen(startState)) return;
      find.ariaPressed = String(open);
      if (!open) return;
      for (const button of view.dom.querySelectorAll<HTMLButtonElement>(
        '.cm-search button:is([name="next"], [name="prev"])',
      ))
        button.title = button.textContent!;
    }),
    EditorState.phrases.of({
      go: "Go",
      next: "Next",
      previous: "Previous",
      all: "All",
      "match case": "Case",
      regexp: "Regex",
      "by word": "Word",
      replace: "Replace",
      "replace all": "Replace all",
    }),
    syntaxHighlighting(classHighlighter),
    syntaxHighlighting(builtins),
    EditorState.tabSize.of(4),
    EditorView.contentAttributes.of({
      "aria-label": name,
      autocapitalize: "off",
      spellcheck: "false",
    }),
  ];
}
