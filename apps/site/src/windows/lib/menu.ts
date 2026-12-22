// SPDX-License-Identifier: MIT
import type { Command } from "../commands.js";

export type MenuItem = Command & { menuLabel?: string; icon?: string; current?: boolean };
let open: (() => void) | undefined;

export function closeMenu() {
  open?.();
}

// Firefox can move focus into a child frame without firing blur or focusin.
// Watch only while the transient control is visible. The owner (a row, for
// example) can disappear independently during a refresh.
export function watch_frame_focus(
  control: HTMLElement,
  leave: () => void,
  owner: Element = control,
) {
  function check() {
    if (!control.isConnected) return;
    if (!owner.isConnected || document.activeElement instanceof HTMLIFrameElement) return leave();
    requestAnimationFrame(check);
  }
  requestAnimationFrame(check);
}

// An explicit, local projection of commands. Never inspect a child document
// or cancel the browser menu before we know the target has actions.
export function contextMenu(root: HTMLElement, items: (target: Element) => MenuItem[]) {
  function show(event: MouseEvent | KeyboardEvent) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const pointer = event instanceof MouseEvent && (event.button !== 0 || event.ctrlKey);
    if (event.target.closest("input, textarea, [contenteditable], a[href]")) return;
    const active = root.getAttribute("aria-activedescendant");
    const target =
      (!pointer && active && document.getElementById(active)) ||
      event.target.closest('[role="option"], button, [tabindex]') ||
      root;
    const anchor = target.closest<HTMLElement>("button,[tabindex]") ?? root;
    if (showMenu(anchor, items(target), pointer ? event : undefined, target))
      event.preventDefault();
  }
  root.addEventListener("contextmenu", show);
  root.addEventListener("keydown", (event) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) show(event);
  });
}

export function showMenu(
  anchor: HTMLElement,
  items: MenuItem[],
  at?: MouseEvent,
  target: Element = anchor,
) {
  const toggle = !at && anchor.ariaExpanded === "true";
  closeMenu();
  if (toggle) return true;
  const menu = document.createElement("div");
  menu.role = "menu";
  menu.ariaLabel = anchor.ariaLabel || "Actions";
  menu.className = "popup";
  // Auto popovers in Firefox and WebKit light-dismiss on the opening
  // pointerup. Only a subsequent outside press should dismiss a right-click.
  menu.popover = "manual";
  menu.tabIndex = -1;
  const controller = new AbortController();
  const { signal } = controller;
  const buttons: HTMLButtonElement[] = [];
  function close() {
    open = undefined;
    target.removeAttribute("data-menu-target");
    controller.abort();
    menu.hidePopover();
    menu.remove();
    if (anchor.hasAttribute("aria-haspopup")) anchor.ariaExpanded = "false";
  }
  function restore() {
    close();
    anchor.focus({ preventScroll: true });
  }
  for (const item of items) {
    if (item.enabled && !item.enabled()) continue;
    const b = document.createElement("button");
    b.role = "menuitem";
    b.tabIndex = -1;
    const text = document.createElement("span");
    text.textContent = item.menuLabel ?? item.label;
    if (item.icon) {
      const icon = document.createElement("i");
      icon.dataset.icon = item.icon;
      icon.ariaHidden = "true";
      b.append(icon);
    }
    if (item.current) b.ariaCurrent = "true";
    b.append(text);
    if (item.shortcut) {
      const hint = document.createElement("kbd");
      hint.textContent = item.shortcut;
      b.append(hint);
    }
    b.onpointermove = (event) => {
      if (event.pointerType === "mouse" && (event.movementX || event.movementY))
        b.focus({ preventScroll: true });
    };
    b.onclick = () => {
      restore();
      if (target.isConnected && (item.enabled?.() ?? true)) item.run();
    };
    buttons.push(b);
    menu.append(b);
  }
  if (!buttons.length) return false;
  target.setAttribute("data-menu-target", "");
  open = close;
  document.body.append(menu);
  menu.showPopover();
  if (anchor.hasAttribute("aria-haspopup")) anchor.ariaExpanded = "true";
  // A pane can still be resizing when the user opens the menu.
  function place() {
    const r = target.getBoundingClientRect();
    const x = at ? at.clientX + 2 : r.left;
    const y = at ? at.clientY + 2 : r.bottom + 3;
    menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + "px";
    menu.style.top =
      Math.max(
        4,
        y + menu.offsetHeight + 4 <= innerHeight
          ? y
          : (at ? at.clientY - 2 : r.top - 3) - menu.offsetHeight,
      ) + "px";
  }
  place();
  const outside = (event: Event) => {
    if (!menu.contains(event.target as Node)) close();
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      // Let the picker's click toggle the menu instead of reopening it.
      if (!at && anchor.ariaExpanded === "true" && anchor.contains(event.target as Node))
        return event.preventDefault();
      outside(event);
    },
    { signal, capture: true },
  );
  watch_frame_focus(menu, close, target);
  document.addEventListener("focusin", outside, { signal });
  if (at && at.buttons & 2) {
    // A deliberate drag into a command selects it on release. Ignore hand jitter.
    document.addEventListener(
      "pointerup",
      (event) => {
        if (
          event.button !== 2 ||
          Math.hypot(event.clientX - at.clientX, event.clientY - at.clientY) < 5
        )
          return;
        const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest("button");
        if (hit && menu.contains(hit)) hit.click();
      },
      { signal, once: true },
    );
  }
  document.addEventListener("scroll", outside, { signal, capture: true });
  window.addEventListener("blur", close, { signal });
  window.addEventListener("resize", place, { signal });
  let prefix = "",
    last = 0;
  menu.onkeydown = (event) => {
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const n = buttons.length;
    let next: number;
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        restore();
        return;
      case "Tab":
        restore();
        return;
      case "ArrowDown":
        next = (index + 1) % n;
        break;
      case "ArrowUp":
        next = index <= 0 ? n - 1 : index - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = n - 1;
        break;
      default: {
        if (
          event.key.length !== 1 ||
          event.key === " " ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey
        )
          return;
        prefix = (event.timeStamp - last < 650 ? prefix : "") + event.key.toLowerCase();
        last = event.timeStamp;
        next = buttons.findIndex((b) =>
          b.querySelector("span")!.textContent.toLowerCase().startsWith(prefix),
        );
      }
    }
    event.preventDefault();
    buttons[next]?.focus();
  };
  if (!at) (buttons.find((b) => b.ariaCurrent) ?? buttons[0])!.focus();
  else menu.focus({ preventScroll: true });
  return true;
}
