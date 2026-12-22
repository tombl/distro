// SPDX-License-Identifier: MIT
import type { Entry, From } from "./commands.js";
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

// Ties keep the order of the path. Prefer verbs over coincidental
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
// Resolves to the chosen entry. `latest` replaces the entries once it is known.
export function palette<E extends Entry>(
  items: E[],
  from: From = "inside",
  latest?: Promise<E[] | undefined>,
) {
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
  const result = Promise.withResolvers<E | null | undefined>();
  function finish(choice?: E | null) {
    watching.abort();
    clearTimeout(waiting);
    panel.ontoggle = null;
    panel.remove();
    result.resolve(choice);
  }
  close.onclick = () => finish();
  // Leave focus on the newly chosen control.
  function leave() {
    finish(null);
  }
  // A click inside a child frame never reaches popover light dismissal, and
  // an app can take focus by itself as it loads. Its view says which it was.
  const watching = new AbortController();
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let uninvited: Element | undefined;
  let tabbed = false;
  function reclaim() {
    clearTimeout(waiting);
    waiting = undefined;
    // Firefox can ignore the field while a frame still has focus, and can
    // take a few tries to make this document the active one.
    if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
    window.focus();
    input.focus();
  }
  function check() {
    const frame = document.activeElement;
    if (uninvited && frame === input) {
      if (document.hasFocus()) uninvited = undefined;
      else reclaim();
    }
    if (!(frame instanceof HTMLIFrameElement)) return;
    if (tabbed) leave();
    else if (frame === uninvited) reclaim();
    // An ordinary web page has no way to say.
    else waiting ??= setTimeout(leave, 200);
  }
  panel.ontoggle = (event) => {
    if (event.newState === "closed") leave();
  };
  let options: { row: HTMLElement; item: E }[] = [];
  let selected = -1;
  let chosen: E | undefined;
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
  function filter(keep?: E) {
    selected = -1;
    options = [];
    input.removeAttribute("aria-activedescendant");
    const query = input.value.toLowerCase().trim();
    const results = items
      .map((item, index) => ({ item, index, score: rank(item, query) }))
      .filter((result) => Number.isFinite(result.score))
      .sort(
        (a, b) =>
          a.score - b.score ||
          (from === "outside" ? b.item.scope - a.item.scope : a.item.scope - b.item.scope) ||
          a.index - b.index,
      );
    const rows = document.createDocumentFragment();
    let group: HTMLElement | undefined;
    let step: number | undefined;
    for (const { item } of results) {
      const { label, source, scope, shortcut, icon } = item;
      if (!group || step !== scope) {
        // Elements in one document share its name. Show it once.
        const repeated = group?.ariaLabel === source;
        step = scope;
        group = document.createElement("div");
        group.role = "group";
        group.ariaLabel = source;
        const owner = document.createElement("small");
        if (!repeated) owner.textContent = owner.title = source;
        owner.setAttribute("aria-hidden", "true");
        group.append(owner, document.createElement("div"));
        rows.append(group);
      }
      const position = options.length;
      const row = option_row(list, position, label);
      options.push({ row, item });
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
      row.onclick = () => finish(item);
      group.lastElementChild!.append(row);
    }
    list.replaceChildren(rows);
    if (!keep) list.scrollTop = 0;
    // Late launchers may improve the default match, never override navigation.
    const kept = results.findIndex(({ item }) => item === keep);
    select(Math.max(kept, 0), kept >= 0);
    chosen = kept < 0 ? undefined : keep;
  }
  panel.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      finish();
      return;
    }
    tabbed = e.key === "Tab";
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
  const { signal } = watching;
  document.addEventListener(
    "viewfocus",
    (event) => {
      if (!(event as CustomEvent<boolean>).detail || tabbed) leave();
      else {
        uninvited = event.target as Element;
        check();
      }
    },
    { signal },
  );
  panel.addEventListener("focusin", () => (tabbed = false));
  // Wait for the browser to say where focus went.
  const blurred = () => {
    if (uninvited || !panel.isConnected) return;
    if (!document.hasFocus() && document.activeElement === input) leave();
  };
  window.addEventListener("blur", () => setTimeout(blurred), { signal });
  // Firefox can move focus into a child frame without firing blur or focusin.
  requestAnimationFrame(function watch() {
    if (!panel.isConnected) return;
    check();
    requestAnimationFrame(watch);
  });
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
  latest?.then((entries) => {
    if (!panel.isConnected || !entries) return;
    items = entries;
    if (pressed) pending = true;
    else filter(chosen);
  });
  return result.promise;
}
