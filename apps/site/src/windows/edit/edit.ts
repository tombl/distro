// SPDX-License-Identifier: MIT
import { decide, edit_name } from "../lib/inline.js";
import { palette } from "../palette.js";
import { basicSetup, EditorView } from "codemirror";
import { Compartment, type Text } from "@codemirror/state";
import { getDialog, keymap } from "@codemirror/view";
import { indentWithTab, undo, redo, undoDepth, redoDepth } from "@codemirror/commands";
import { gotoLine, selectSelectionMatches } from "@codemirror/search";
import { source } from "../lib/source.js";
import { filetype } from "../lib/filetype.js";
import { command, session } from "../window.js";

// Without a file the buffer is untitled until its first save names it.
let name = new URLSearchParams(location.hash.slice(1)).get("file") || "";
document.title = name || "Untitled";
const app = await session(palette);
app.title(document.title, "edit");
const position = document.querySelector<HTMLButtonElement>("#position")!;
const status = document.querySelector("output")!;
const save_button = document.querySelector<HTMLButtonElement>("#save")!;
const find = document.querySelector<HTMLButtonElement>("#find")!;
const footer = document.querySelector("footer")!;

function failure(error: unknown) {
  status.classList.remove("quiet");
  status.classList.add("error");
  status.textContent = error instanceof Error ? error.message : String(error);
}

async function start() {
  const response = await fetch("/file");
  if (!response.ok) throw Error(await response.text());
  const bytes = await response.arrayBuffer();
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = raw.slice(bom.length);
  const eol = text.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  let fresh = response.headers.get("X-New-File") === "1";
  let saving = false;
  let dirty = false;
  let guarded = false;
  let saved: Text;
  let naming: Promise<boolean> | undefined;
  const wrap = new Compartment();
  const syntax = new Compartment();
  const editor = new EditorView({
    parent: document.querySelector("main")!,
    doc: text,
    extensions: [
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            void save(false);
            return true;
          },
        },
        {
          key: "Mod-Enter",
          run: () => {
            void save(true);
            return true;
          },
        },
        indentWithTab,
      ]),
      basicSetup,
      wrap.of([]),
      syntax.of(source(name || "Untitled", filetype(name, text), find)),
      EditorView.updateListener.of((update) => {
        const pressed = String(!!getDialog(update.view, "cm-goto-line"));
        if (position.ariaPressed !== pressed) position.ariaPressed = pressed;
        if (update.docChanged) sync();
        if (update.docChanged || update.selectionSet) cursor();
      }),
    ],
  });
  saved = editor.state.doc;
  function enter() {
    if (footer.hidden) return;
    editor.focus();
    // Firefox can reset the DOM caret while CodeMirror still holds the correct range.
    // WebKit refuses focus() until someone uses the app, but takes a caret.
    if (document.hasFocus()) {
      const range = editor.state.selection.main;
      const a = editor.domAtPos(range.anchor);
      const b = editor.domAtPos(range.head);
      getSelection()?.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
    }
  }
  app.onFocus(enter);

  function cursor() {
    const offset = editor.state.selection.main.head;
    const line = editor.state.doc.lineAt(offset);
    position.textContent = `Ln ${line.number}, Col ${offset - line.from + 1}`;
  }

  async function request_close() {
    if (!dirty && !saving) return app.close();
    const choice = await decide(footer, "Save changes to " + document.title + "?", "Discard", true);
    if (choice === "action") app.close();
    else if (choice === "save") await save(true);
    else if (document.activeElement === document.body) editor.focus();
  }

  function sync() {
    const changed = !editor.state.doc.eq(saved);
    if (changed !== dirty) {
      dirty = changed;
      app.title(document.title + (dirty ? " •" : ""));
    }
    if (guarded !== (dirty || saving)) {
      guarded = dirty || saving;
      app.onClose(guarded ? request_close : null);
    }
    save_button.disabled = saving || (!dirty && !fresh);
    status.classList.remove("error");
    status.classList.toggle("quiet", dirty && !saving);
    status.textContent = saving ? "Saving…" : dirty ? "Unsaved" : fresh ? "New file" : "Saved";
  }

  // Ask for a new file name in place of the status, like a minibuffer.
  function choose_name() {
    naming ??= new Promise<boolean>((resolve) => {
      const input = edit_name(
        status,
        "untitled.txt",
        "Save as",
        async (value) => {
          const response = await fetch("/name", { method: "POST", body: value.trim() });
          const message = await response.text();
          if (!response.ok) throw Error(message || "Cannot use that name");
          name = document.title = message;
          const mode = filetype(name, editor.state.doc.toString());
          editor.dispatch({ effects: syntax.reconfigure(source(name, mode, find)) });
          app.title(name + (dirty ? " •" : ""));
          resolve(true);
        },
        {
          stem: true,
          placeholder: "File name",
          focus: editor.contentDOM,
          cancel: () => resolve(false),
          invalid(error) {
            input.setCustomValidity(error instanceof Error ? error.message : String(error));
            input.reportValidity();
          },
        },
      );
      input.title = "File name or path, relative to the home folder";
      input.addEventListener("input", () => input.setCustomValidity(""));
    }).finally(() => (naming = undefined));
    return naming;
  }

  async function save(finish: boolean) {
    if (saving) return;
    if (!name) {
      if (!(await choose_name())) return;
      editor.focus();
    }
    if (!dirty && !fresh) {
      if (finish) app.close();
      return;
    }
    // The user can keep typing while the guest writes this immutable snapshot.
    const pending = editor.state.doc;
    const body = new TextEncoder().encode(bom + pending.sliceString(0, undefined, eol));
    if (body.length > 4 * 1024 * 1024) return failure("Save limit is 4 MiB");
    saving = true;
    sync();
    try {
      const result = await fetch("/file", { method: "PUT", body });
      const message = await result.text();
      if (!result.ok) throw Error(message || "Save failed");
      saved = pending;
      fresh = false;
      saving = false;
      sync();
      if (finish && !dirty) app.close();
    } catch (error) {
      saving = false;
      sync();
      failure(error);
    }
  }

  save_button.onclick = () => {
    void save(false);
    if (!naming) editor.focus();
  };
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "Command" : "Ctrl";
  save_button.title = "Save (" + mod + "+S)";
  find.title = "Find (" + mod + "+F)";
  position.title = "Go to line (" + (mod === "Command" ? "Command+Option" : "Ctrl+Alt") + "+G)";
  command(document, {
    label: "Save",
    shortcut: mod + "+S",
    enabled: () => !save_button.disabled,
    run: () => save_button.click(),
  });
  command(document, {
    label: "Save and close",
    shortcut: mod + "+Enter",
    enabled: () => !save_button.disabled,
    run: () => void save(true),
  });
  command(document, {
    label: "Find",
    shortcut: mod + "+F",
    run: () => find.click(),
  });
  command(editor.dom, {
    label: "Go to line",
    shortcut: (mod === "Command" ? "Command+Option" : "Ctrl+Alt") + "+G",
    enabled: () => position.ariaPressed !== "true",
    run: () => position.click(),
  });
  command(editor.contentDOM, {
    label: "Undo",
    shortcut: mod + "+Z",
    enabled: () => undoDepth(editor.state) > 0,
    run: () => undo(editor),
  });
  command(editor.contentDOM, {
    label: "Redo",
    shortcut: mod === "Command" ? "Command+Shift+Z" : "Ctrl+Y",
    enabled: () => redoDepth(editor.state) > 0,
    run: () => redo(editor),
  });
  command(editor.contentDOM, {
    label: "Select all occurrences",
    shortcut: mod + "+Shift+L",
    enabled: () => !editor.state.selection.main.empty,
    run: () => selectSelectionMatches(editor),
  });
  command(document, {
    get label() {
      return editor.lineWrapping ? "Disable line wrapping" : "Enable line wrapping";
    },
    run() {
      editor.dispatch({
        effects: wrap.reconfigure(editor.lineWrapping ? [] : EditorView.lineWrapping),
      });
    },
  });
  position.disabled = false;
  position.onclick = () => {
    const panel = getDialog(editor, "cm-goto-line");
    if (!panel) return gotoLine(editor);
    // Let CodeMirror cancel the pending jump and restore editor focus.
    panel.dom.querySelector<HTMLButtonElement>(".cm-dialog-close")!.click();
    editor.focus();
  };
  find.disabled = false;
  cursor();
  sync();
  enter();
}

void start().catch(failure);
