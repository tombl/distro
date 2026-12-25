// SPDX-License-Identifier: MIT
import { command } from "../window.js";
import { contextMenu } from "./menu.js";

export type RecordLines = { first: number; last: number };

interface Options {
  column?: number;
  numeric?: number[];
  descending?: number[];
  select?: (range?: RecordLines) => void;
  keywords?: (row: string[]) => string;
  /** Read a numeric cell that carries a unit. */
  measure?: (cell: string) => number;
  /** What an empty table means, when that isn't obvious. */
  empty?: () => string | undefined;
  decorate?: (tr: HTMLTableRowElement, row: string[], first: boolean) => void;
}

export function data_table(root: HTMLElement, options: Options = {}) {
  let column = options.column ?? -1;
  const { select } = options;
  const filter = root.querySelector<HTMLInputElement>('input[type="search"]');
  const count = root.querySelector("output");
  const head = root.querySelector("thead")!;
  const body = root.querySelector("tbody")!;
  const measure = options.measure ?? parseFloat;
  const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  let rows: string[][] = [];
  let direction = 1;
  const ranges = new Map<string[], RecordLines>();
  let selected: string[] | undefined;
  const numeric: boolean[] = [];

  function render() {
    const query = filter?.value.toLowerCase();
    const matches = query
      ? rows.filter(
          (row) =>
            row.some((cell) => cell.toLowerCase().includes(query)) ||
            options.keywords?.(row).toLowerCase().includes(query),
        )
      : rows.slice();
    if (column >= 0)
      matches.sort((a, b) => {
        const left = a[column] ?? "";
        const right = b[column] ?? "";
        if (numeric[column] && (left === "—" || right === "—"))
          return Number(left === "—") - Number(right === "—");
        const difference = numeric[column] ? measure(left) - measure(right) : 0;
        return direction * (difference || compare.compare(left, right));
      });
    for (const [index, cell] of head.querySelectorAll("th[data-column]").entries()) {
      if (index === column)
        cell.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
      else cell.removeAttribute("aria-sort");
    }
    if (selected && !matches.includes(selected)) {
      selected = undefined;
      select?.();
    }
    if (count) {
      const total = rows.length.toLocaleString();
      const label = query ? matches.length.toLocaleString() + " of " + total : total;
      const unit =
        rows.length === 1 ? (count.dataset.one ?? "row") : (count.dataset.many ?? "rows");
      count.textContent = label + " " + unit;
    }
    const cells = document.createDocumentFragment();
    for (const row of matches) {
      const tr = document.createElement("tr");
      if (select) {
        const range = ranges.get(row)!;
        const gutter = document.createElement("th");
        gutter.scope = "row";
        const button = document.createElement("button");
        button.textContent = String(range.first);
        button.title = "Select source line " + range.first;
        button.tabIndex = row === (selected ?? matches[0]) ? 0 : -1;
        button.setAttribute("aria-pressed", String(row === selected));
        button.onkeydown = (event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const next =
            event.key === "ArrowDown" ? tr.nextElementSibling : tr.previousElementSibling;
          const target = next?.querySelector("button");
          target?.click();
          target?.scrollIntoView({ block: "nearest", inline: "nearest" });
        };
        tr.onclick = (event) => {
          if (event.target !== button && !getSelection()?.isCollapsed) return;
          const previous = body.querySelector('button[tabindex="0"]');
          previous?.setAttribute("tabindex", "-1");
          previous?.setAttribute("aria-pressed", "false");
          selected = selected === row ? undefined : row;
          button.tabIndex = 0;
          button.focus({ preventScroll: true });
          button.setAttribute("aria-pressed", String(!!selected));
          select(selected ? range : undefined);
        };
        gutter.append(button);
        tr.append(gutter);
      }
      for (const [i, field] of row.entries()) {
        const cell = tr.insertCell();
        cell.textContent = field;
        if (numeric[i]) cell.className = "number";
      }
      options.decorate?.(tr, row, row === matches[0]);
      cells.append(tr);
    }
    if (!matches.length) {
      const empty = document.createElement("tr");
      const cell = empty.insertCell();
      cell.className = "empty";
      cell.colSpan = head.rows[0]!.cells.length;
      cell.textContent = options.empty?.() ?? (query ? "No matching rows" : "No rows");
      cells.append(empty);
    }
    body.replaceChildren(cells);
  }

  if (filter) filter.oninput = render;
  return (data: string[][]) => {
    const [header, ...lines] = data;
    if (!header?.length) throw Error("Missing header");
    if (lines.length > 10000 || data.reduce((n, row) => n + row.length, 0) > 50000)
      throw Error("Table exceeds 10,000 rows or 50,000 cells");
    if (!head.rows.length) {
      // Quoted newlines belong to the record. Keep its address through sorts and filters.
      if (select) {
        let first = 1;
        for (const row of data) {
          const last = row.reduce((n, value) => n + (value.match(/\r\n?|\n/g)?.length ?? 0), first);
          ranges.set(row, { first, last });
          first = last + 1;
        }
      }
      const tr = head.insertRow();
      if (select) {
        const label = document.createElement("th");
        label.textContent = "#";
        label.title = "Source line";
        tr.append(label);
      }
      for (const [i, label] of header.entries()) {
        numeric[i] =
          options.numeric?.includes(i) ||
          (lines.length > 0 && lines.every((row) => /^[-+]?\d+(\.\d+)?%?$/.test(row[i] ?? "")));
        const th = document.createElement("th");
        th.dataset.column = String(i);
        if (numeric[i]) th.className = "number";
        const button = document.createElement("button");
        button.textContent = label;
        button.setAttribute("aria-label", label);
        function sort(order: number) {
          direction = order;
          column = i;
          render();
        }
        button.onclick = () =>
          sort(column === i ? -direction : options.descending?.includes(i) ? -1 : 1);
        const actions = [
          {
            label: "Sort ascending",
            enabled: () => column !== i || direction !== 1,
            run: () => sort(1),
          },
          {
            label: "Sort descending",
            enabled: () => column !== i || direction !== -1,
            run: () => sort(-1),
          },
          {
            label: "Clear sort",
            enabled: () => column === i,
            run: () => {
              column = -1;
              render();
            },
          },
        ];
        for (const action of actions) command(button, action);
        contextMenu(button, () => actions);
        th.append(button);
        tr.append(th);
      }
    }
    rows = lines;
    render();
  };
}
