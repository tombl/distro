// SPDX-License-Identifier: MIT
import { hold_focus } from "./menu.js";

// Replace a label in place. A blur never commits a partial name.
export function edit_name(
  label: HTMLElement,
  name: string,
  description: string,
  commit: (value: string) => Promise<void> | void,
  options: {
    stem?: boolean;
    placeholder?: string;
    cancel?: () => void;
    focus?: HTMLElement;
    invalid?: (error: unknown) => void;
  } = {},
) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "inline-name";
  input.ariaLabel = description;
  input.placeholder = options.placeholder ?? "";
  input.autocomplete = "off";
  input.autocapitalize = "off";
  input.spellcheck = false;
  input.value = name;
  label.hidden = true;
  label.after(input);
  let pending = false;
  function finish(cancelled: boolean) {
    input.onblur = null;
    label.hidden = false;
    input.remove();
    if (cancelled) options.cancel?.();
  }
  function cancel() {
    if (!pending) finish(true);
  }
  // A frame, or another window, may have taken focus. hold_focus decides those.
  input.onblur = () =>
    setTimeout(() => {
      const now = document.activeElement;
      if (input.isConnected && now !== input && !(now instanceof HTMLIFrameElement)) cancel();
    });
  hold_focus(input, cancel);
  input.onpointerdown = input.onclick = (event) => event.stopPropagation();
  input.onkeydown = async (event) => {
    event.stopPropagation();
    if (pending || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      finish(true);
      (options.focus ?? label).focus({ preventScroll: true });
    } else if (event.key === "Enter") {
      event.preventDefault();
      pending = input.readOnly = true;
      try {
        await commit(input.value);
        finish(false);
        if (label.isConnected) label.focus({ preventScroll: true });
      } catch (error) {
        pending = input.readOnly = false;
        if (document.activeElement !== input) return finish(true);
        options.invalid?.(error);
      }
    }
  };

  input.focus();
  const dot = name.lastIndexOf(".");
  input.setSelectionRange(0, options.stem && dot > 0 ? dot : name.length);
  return input;
}

// Keep the subject visible while its usual controls yield to a decision.
// Leaving the controls cancels. The rest of the document stays interactive.
export function decide(bar: HTMLElement, question: string, action: string, save = false) {
  const result = Promise.withResolvers<"cancel" | "action" | "save">();
  if (bar.hidden) return Promise.resolve("cancel" as const);
  const strip = document.createElement("div");
  strip.className = "bar decision";
  strip.role = "group";
  strip.ariaLabel = question;
  const title = document.createElement("strong");
  title.textContent = question;
  strip.append(title);
  const controller = new AbortController();
  const previous = document.activeElement;
  function finish(choice: "cancel" | "action" | "save", restore = true) {
    controller.abort();
    bar.hidden = false;
    strip.remove();
    if (restore && previous instanceof HTMLElement && previous.isConnected)
      previous.focus({ preventScroll: true });
    result.resolve(choice);
  }
  const buttons = document.createElement("div");
  strip.append(buttons);
  function button(text: string, choice: "cancel" | "action" | "save") {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.className = choice === "action" ? "destructive" : choice === "save" ? "primary" : "";
    b.onclick = () => finish(choice);
    buttons.append(b);
    return b;
  }
  const cancel = button("Cancel", "cancel");
  button(action, "action");
  if (save) button("Save", "save");
  strip.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      finish("cancel");
    }
  };
  for (const type of ["pointerdown", "focusin"])
    document.addEventListener(
      type,
      (event) => {
        if (!strip.contains(event.target as Node)) finish("cancel", false);
      },
      { capture: true, signal: controller.signal },
    );
  bar.hidden = true;
  bar.after(strip);
  cancel.focus({ preventScroll: true });
  return result.promise;
}
