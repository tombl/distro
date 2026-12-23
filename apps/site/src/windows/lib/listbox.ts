// SPDX-License-Identifier: MIT
function row_height(list: HTMLElement) {
  return parseFloat(getComputedStyle(list).getPropertyValue("--row"));
}

// Virtualised options need their parity and position in the full result set.
export function option_row(list: HTMLElement, index: number, title: string, selected = false) {
  const row = document.createElement("div");
  row.role = "option";
  row.id = list.id + "-" + index;
  row.title = title;
  row.ariaSelected = String(selected);
  row.classList.toggle("even", index % 2 === 1);
  return row;
}

interface Options<T> {
  label(item: T): string;
  activate(item: T, event: MouseEvent | KeyboardEvent): void;
  render?(row: HTMLElement, item: T, index: number): void;
  selectable?(item: T): boolean;
  change?(count: number): void;
  navigate?(item: T): void;
  input?: HTMLInputElement;
  virtual?: HTMLElement;
}

// The host owns the records. Replacing them resets the selection, so an
// index from a previous directory or query can never refer to new content.
export function listbox<T>(list: HTMLElement, options: Options<T>) {
  const control = options.input ?? list;
  const layer = options.virtual ?? list;
  const multiple = list.ariaMultiSelectable === "true";
  let items: readonly T[] = [];
  let cursor = 0,
    anchor = 0;
  let selection = new Set<number>();
  let prefix = "",
    last = 0;
  let height = row_height(list);

  function paint() {
    const first = options.virtual ? Math.max(0, Math.floor(list.scrollTop / height) - 2) : 0;
    const end = options.virtual
      ? Math.min(items.length, first + Math.ceil(list.clientHeight / height) + 5)
      : items.length;
    const rows = document.createDocumentFragment();
    function append(i: number) {
      const item = items[i]!;
      const title = options.label(item);
      const row = option_row(list, i, title, selection.has(i));
      if (options.virtual) {
        row.setAttribute("aria-posinset", String(i + 1));
        row.setAttribute("aria-setsize", String(items.length));
        row.style.top = i * height + "px";
      }
      if (options.render) options.render(row, item, i);
      else row.append(title);
      if (options.input) row.onmousedown = (event) => event.preventDefault();
      row.onclick = (event) => {
        if (list.ariaBusy === "true") return;
        control.focus({ preventScroll: true });
        const toggle = multiple && (event.ctrlKey || event.metaKey);
        const extend = multiple && event.shiftKey;
        select(i, extend, toggle);
        if (!extend && !toggle) options.activate(item, event);
      };
      rows.append(row);
    }
    for (let i = first; i < end; i++) append(i);
    // A combobox must keep its active descendant mounted during scrolling.
    if (items.length && (cursor < first || cursor >= end)) append(cursor);
    layer.replaceChildren(rows);
  }

  function focus_row(index: number) {
    if (!options.virtual) list.children[cursor]?.removeAttribute("data-active");
    cursor = Math.max(0, Math.min(index, items.length - 1));
    if (!items.length) return control.removeAttribute("aria-activedescendant");
    if (options.virtual) {
      const y = cursor * height;
      if (y < list.scrollTop) list.scrollTop = y;
      else if (y + height > list.scrollTop + list.clientHeight)
        list.scrollTop = y + height - list.clientHeight;
    } else {
      const row = list.children[cursor]!;
      row.setAttribute("data-active", "");
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    control.setAttribute("aria-activedescendant", list.id + "-" + cursor);
  }

  function select(index: number, extend = false, toggle = false) {
    focus_row(index);
    const next = toggle ? new Set(selection) : new Set<number>();
    if (!extend) anchor = cursor;
    if (toggle && !extend && next.has(cursor)) next.delete(cursor);
    else if (items.length) {
      for (let i = Math.min(anchor, cursor); i <= Math.max(anchor, cursor); i++) {
        if (options.selectable?.(items[i]!) !== false) next.add(i);
      }
    }
    if (!options.virtual) {
      for (const i of selection) if (!next.has(i)) list.children[i]!.ariaSelected = "false";
      for (const i of next) if (!selection.has(i)) list.children[i]!.ariaSelected = "true";
    }
    selection = next;
    if (options.virtual) paint();
    options.change?.(next.size);
  }

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey || list.ariaBusy === "true")
      return;
    if (event.ctrlKey || event.metaKey) {
      if (!multiple || options.input) return;
      if (event.key.toLowerCase() === "a") {
        anchor = 0;
        select(items.length - 1, true);
      } else if (event.key === " ") select(cursor, false, true);
      else if (event.key === "ArrowDown") focus_row(cursor + 1);
      else if (event.key === "ArrowUp") focus_row(cursor - 1);
      else return;
      event.preventDefault();
      return;
    }
    if (event.key === "Enter" && items.length) {
      event.preventDefault();
      select(cursor);
      options.activate(items[cursor]!, event);
      return;
    }
    if (event.key === "Escape" && selection.size > 1) {
      event.preventDefault();
      select(cursor);
      return;
    }
    const page = Math.max(1, Math.floor(list.clientHeight / height) - 1);
    let index: number;
    switch (event.key) {
      case "ArrowUp":
        index = cursor - 1;
        break;
      case "ArrowDown":
        index = cursor + 1;
        break;
      case "PageUp":
        index = cursor - page;
        break;
      case "PageDown":
        index = cursor + page;
        break;
      default:
        if (options.input) return; // Preserve text editing and cursor movement.
        if (event.key === "Home") index = 0;
        else if (event.key === "End") index = items.length - 1;
        else {
          if (event.key.length !== 1 || event.key === " ") return;
          prefix = (event.timeStamp - last < 700 ? prefix : "") + event.key.toLowerCase();
          last = event.timeStamp;
          index = items.findIndex((item) => options.label(item).toLowerCase().startsWith(prefix));
          if (index < 0) return;
        }
    }
    event.preventDefault();
    const extend = multiple && event.shiftKey;
    select(index, extend);
    if (!extend && items.length) options.navigate?.(items[cursor]!);
  }
  control.addEventListener("keydown", keydown);

  if (options.virtual) {
    list.addEventListener("scroll", paint);
    new ResizeObserver(() => {
      height = row_height(list);
      layer.style.height = items.length * height + "px";
      paint();
    }).observe(list);
  }

  return {
    keydown,
    get current() {
      return items[cursor];
    },
    get selected() {
      return [...selection].map((index) => items[index]!);
    },
    group(index: number) {
      return selection.has(index) ? [...selection] : [index];
    },
    select(index: number) {
      select(index);
    },
    set(data: readonly T[], initial = -1) {
      items = data;
      selection.clear();
      cursor = anchor = 0;
      prefix = "";
      height = row_height(list);
      if (options.virtual) layer.style.height = items.length * height + "px";
      else paint();
      if (initial >= 0) select(initial);
      else {
        focus_row(0);
        if (options.virtual) paint();
        options.change?.(0);
      }
    },
  };
}
