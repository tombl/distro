// SPDX-License-Identifier: MIT
import type { Entry } from "./commands.js";
import { watch_frame_focus } from "./lib/menu.js";
import { option_row } from "./lib/listbox.js";

// Constrain loose matches to a word. "sv" should find Save without Close pane.
function abbreviated(word: string, term: string) {
  let from = 0;
  for (const char of term) {
    from = word.indexOf(char, from) + 1;
    if (!from) return false;
  }
  return true;
}

// Stable ties keep the nearest scope first. Prefer verbs over coincidental
// matches in a filename, while allowing "sac", "sv" and "save one.txt".
function rank({ label, source }: Entry, query: string) {
  if (!query) return 0;
  const text = label.toLowerCase();
  if (text === query) return 0;
  if (text.startsWith(query)) return 1;
  const words = text.split(/[^\p{L}\p{N}]+/u);
  const initials = words.map((word) => word.slice(0, 1)).join("");
  let score = 2;
  for (const term of query.split(/\s+/)) {
    if (words.some((word) => word.startsWith(term))) continue;
    if (initials.startsWith(term)) score += 1;
    else if (text.includes(term)) score += 2;
    else if (source.toLowerCase().includes(term)) score += 3;
    else if (words.some((word) => abbreviated(word, term))) score += 4;
    else return Infinity;
  }
  return score;
}

// Only the outer presenter creates UI. Keep focus in one field while filtering.
export function palette(items: Entry[], more?: Promise<Entry[]>) {
  const panel = document.createElement("div");
  panel.className = "palette";
  panel.popover = "auto";
  panel.role = "group";
  panel.setAttribute("aria-label", "Commands");
  panel.innerHTML = `
    <div class="query">
      <input type="text" role="combobox" aria-label="Search commands"
        aria-controls="choices" aria-expanded="true" aria-autocomplete="list"
        autocomplete="off" autocapitalize="off" spellcheck="false">
      <button aria-label="Close commands" type="button"></button>
    </div>
    <div class="rows" id="choices" role="listbox" aria-label="Commands" data-empty="No matching commands"></div>`;
  const input = panel.querySelector("input")!;
  const list = panel.querySelector<HTMLElement>("#choices")!;
  const close = panel.querySelector("button")!;
  const result = Promise.withResolvers<number | null | undefined>();
  function finish(index?: number | null) {
    window.removeEventListener("blur", leave);
    panel.ontoggle = null;
    panel.remove();
    result.resolve(index);
  }
  close.onclick = () => finish();
  // A click inside a child frame never reaches popover light dismissal.
  // Leave focus on the newly chosen control.
  function leave() {
    finish(null);
  }
  panel.ontoggle = (event) => {
    if (event.newState === "closed") leave();
  };
  let options: { row: HTMLElement; item: Entry }[] = [];
  let selected = -1;
  let chosen: Entry | undefined;
  function select(index: number, scroll = true) {
    const option = options[index];
    if (!option || selected === index) return;
    const { row, item } = option;
    chosen = item;
    if (selected >= 0) options[selected]!.row.ariaSelected = "false";
    selected = index;
    row.ariaSelected = "true";
    input.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  }
  function filter(keep?: Entry) {
    selected = -1;
    options = [];
    input.removeAttribute("aria-activedescendant");
    const query = input.value.toLowerCase().trim();
    const results = items
      .map((item, index) => ({ item, index, score: rank(item, query) }))
      .filter((result) => Number.isFinite(result.score))
      .sort((a, b) => a.score - b.score);
    const rows = document.createDocumentFragment();
    let group: HTMLElement | undefined;
    for (const {
      item: { label, source, shortcut, icon },
      index,
    } of results) {
      if (!group || group.ariaLabel !== source) {
        group = document.createElement("div");
        group.role = "group";
        group.ariaLabel = source;
        const owner = document.createElement("small");
        owner.textContent = owner.title = source;
        owner.setAttribute("aria-hidden", "true");
        group.append(owner, document.createElement("div"));
        rows.append(group);
      }
      const position = options.length;
      const row = option_row(list, position, label);
      options.push({ row, item: items[index]! });
      const title = document.createElement("span");
      title.textContent = label;
      if (icon) {
        const glyph = document.createElement("i");
        glyph.dataset.icon = icon;
        glyph.setAttribute("aria-hidden", "true");
        row.append(glyph);
      }
      row.append(title);
      if (shortcut) {
        const hint = document.createElement("kbd");
        hint.textContent = shortcut;
        row.append(hint);
      }
      row.onpointermove = (e) => {
        if (e.pointerType === "mouse" && (e.movementX || e.movementY)) select(position, false);
      };
      row.onmousedown = (e) => e.preventDefault();
      row.onclick = () => finish(index);
      group.lastElementChild!.append(row);
    }
    list.replaceChildren(rows);
    if (!keep) list.scrollTop = 0;
    select(keep ? results.findIndex(({ item }) => item === keep) : 0, !!keep);
    // Late launchers may improve the default match, never override navigation.
    chosen = keep;
  }
  panel.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      finish();
      return;
    }
    if (e.target !== input) return;
    const count = options.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count) select((selected + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      if (!count) return;
      const step = Math.max(1, Math.floor(list.clientHeight / options[0]!.row.offsetHeight) - 1);
      select(Math.max(0, Math.min(count - 1, selected + (e.key === "PageUp" ? -step : step))));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) options[selected]?.row.click();
    }
  };
  input.oninput = () => filter();
  document.body.append(panel);
  if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
  panel.showPopover();
  input.focus();
  window.addEventListener("blur", leave);
  watch_frame_focus(panel, leave);
  filter();
  // Open immediately. A slow guest should never hold up typing or Escape.
  // Replacing a row between pointerdown and click loses that click.
  let pressed = false;
  let pending = false;
  list.onpointerdown = () => {
    pressed = true;
  };
  panel.onpointerup = panel.onpointercancel = () => {
    pressed = false;
    if (pending) {
      pending = false;
      requestAnimationFrame(() => {
        if (panel.isConnected) filter(chosen);
      });
    }
  };
  more?.then((extra) => {
    if (!panel.isConnected || !extra.length) return;
    items = items.concat(extra);
    if (pressed) pending = true;
    else filter(chosen);
  });
  return result.promise;
}
