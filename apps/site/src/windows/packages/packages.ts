// SPDX-License-Identifier: MIT
import { palette } from "../palette.js";
import { command, session } from "../window.js";
import { data_table } from "../lib/table.js";
import { decide } from "../lib/inline.js";
import { contextMenu } from "../lib/menu.js";
import { bytes, names, packages, reader, reason, size, steps } from "./apk.js";
import type { Entry, Package } from "./apk.js";

const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
  document.getElementById(id) as T;
const input = document.querySelector("input")!;
const body = document.querySelector("tbody")!;
const panel = document.querySelector("aside")!;
const facts = document.querySelector("dl")!;
const bar = document.querySelector("progress")!;
const views = [...document.querySelectorAll<HTMLButtonElement>("[data-view]")];
const app = await session(palette);
app.title("Packages", "package");
app.onFocus(() => {
  input.focus();
  // A terminal may have changed something in the meantime.
  if (loaded) void load();
});

interface Details extends Entry {
  depends?: string[];
  "reverse-depends"?: string[];
  license?: string;
  contents?: string[];
}
// Without one of these, the system can't start or change its packages.
const system = ["apk-tools", "busybox", "lowland-boot", "lowland-workspace"];
let all = new Map<string, Package>();
let view = "all";
let selected: string | undefined;
let launcher: string | undefined;
// What apk would remove along with the selected package.
let along: string[] = [];
let loaded = false;
let busy = false;
let version = 0;

function inform(text: string, failed = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", failed);
}
function summary() {
  const here = [...all.values()].filter((item) => item.installed);
  inform(here.length + " installed, " + size(here.reduce((n, item) => n + item.size, 0)));
}
const list = (items: string[]) => new Intl.ListFormat("en").format(items);

async function request(path: string, text?: string) {
  const response = await fetch(path, text === undefined ? {} : { method: "POST", body: text });
  if (!response.ok) throw Error(await response.text());
  return response;
}
async function output(path: string, text?: string) {
  const read = reader(() => {});
  read.push(await (await request(path, text)).text());
  return read.end();
}
async function query<T>(path: string, text?: string) {
  // apk also fails a query when one package lacks a field, such as the status
  // of one that isn't installed. A reply cut short doesn't parse.
  const result = await output(path, text);
  try {
    return JSON.parse(result.text) as T[];
  } catch {
    throw Error("apk could not read its database");
  }
}

const row_for = (name = selected) =>
  name ? body.querySelector<HTMLButtonElement>(`[data-name="${CSS.escape(name)}"] button`) : null;
function highlight() {
  const active = row_for();
  for (const button of body.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button === active));
    button.tabIndex = button === (active ?? body.querySelector("button")) ? 0 : -1;
  }
}
function hide() {
  const previous = row_for();
  selected = undefined;
  version++;
  panel.hidden = true;
  highlight();
  (previous ?? input).focus({ preventScroll: true });
}

const update = data_table(document.body, {
  column: 0,
  numeric: [2],
  descending: [2],
  measure: bytes,
  empty: () => (view === "updates" && !input.value ? "Everything is up to date" : undefined),
  decorate(tr, row, first) {
    const name = row[0]!;
    tr.dataset.name = name;
    const button = document.createElement("button");
    button.textContent = name;
    button.tabIndex = selected === name || (!selected && first) ? 0 : -1;
    button.setAttribute("aria-pressed", String(selected === name));
    tr.cells[0]!.replaceChildren(button);
    tr.cells[1]!.title = row[1]!;
    if (all.get(name)!.update) tr.cells[3]!.className = "update";
    tr.onclick = (event) => {
      if (event.target !== button && !getSelection()?.isCollapsed) return;
      if (selected === name) return hide();
      button.focus({ preventScroll: true });
      void inspect(name);
    };
    button.onkeydown = (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const next = event.key === "ArrowDown" ? tr.nextElementSibling : tr.previousElementSibling;
      if (!next && event.key === "ArrowUp") input.focus();
      else next?.querySelector("button")?.click();
    };
  },
});

function render() {
  const items = [...all.values()];
  const updates = items.filter((item) => item.update);
  for (const button of views) {
    button.ariaPressed = String(button.dataset.view === view);
    if (button.dataset.view === "updates")
      button.textContent = updates.length ? "Updates " + updates.length : "Updates";
  }
  $("upgrade").hidden = view !== "updates" || !updates.length;
  $("upgrade").disabled = busy;
  const focused = document.activeElement?.closest<HTMLElement>("tr[data-name]")?.dataset.name;
  update([
    ["Name", "What it does", "Size", "Status"],
    ...items
      .filter((item) => view === "all" || (view === "updates" ? item.update : item.installed))
      .map((item) => [
        item.name,
        item.description,
        size(item.size),
        item.update ? "Update" : item.installed ? "Installed" : "",
      ]),
  ]);
  if (focused) (row_for(focused) ?? input).focus({ preventScroll: true });
}

function fact(label: string, ...values: (string | Node)[]) {
  const term = document.createElement("dt");
  const value = document.createElement("dd");
  term.textContent = label;
  value.append(...values);
  facts.append(term, value);
}
function links(items: string[]) {
  return items.flatMap((name, index) => {
    const link = document.createElement("button");
    link.textContent = name;
    link.onclick = () => reveal(name);
    return index ? [", ", link] : [link];
  });
}

async function inspect(name: string) {
  const item = all.get(name);
  if (!item) return;
  const current = ++version;
  const changed = selected !== name;
  selected = name;
  panel.hidden = false;
  highlight();
  $("title").textContent = name;
  $("description").textContent = item.description;
  $("description").hidden = !item.description;
  const apply = $("apply");
  apply.hidden = !!item.installed && !item.update;
  apply.textContent = item.installed ? "Update" : "Install";
  $("remove").hidden = !item.installed;
  // Wait for apk's answer before offering a change.
  if (changed) $("remove").disabled = true;
  apply.disabled = busy;
  function basics() {
    facts.replaceChildren();
    fact("Version", item!.update ? item!.installed + " → " + item!.version : item!.version);
    fact("Size", size(item!.size));
  }
  if (changed) {
    basics();
    $("plan").textContent = "";
    along = [];
    $("open").hidden = true;
    row_for()?.scrollIntoView({ block: "nearest" });
  }
  try {
    const plans = (verb: string, wanted: boolean) =>
      wanted && !busy ? output("/plan", verb + " " + name) : undefined;
    const [found, change, removal] = await Promise.all([
      query<Details>("/details", name),
      plans(item.installed ? "upgrade" : "add", !item.installed || !!item.update),
      plans("del", !!item.installed),
    ]);
    if (current !== version) return;
    const here = found.find((entry) => entry.status?.includes("installed"));
    const details = here ?? found.at(-1);
    if (!details) return;
    basics();
    if (details.license && details.license !== "unknown") fact("Licence", details.license);
    const needs = names(details.depends).filter((other) => all.has(other));
    if (needs.length) fact("Needs", ...links(needs));
    const users = (details["reverse-depends"] ?? []).filter((other) => all.get(other)?.installed);
    const essential = system.includes(name);
    if (essential) fact("Needed by", "Lowland itself");
    else if (users.length) fact("Needed by", ...links(users));
    $("remove").disabled = busy || essential || !!users.length;
    launcher = here?.contents
      ?.map((path) => /^usr\/share\/applications\/(.+)\.desktop$/.exec(path)?.[1])
      .find(Boolean);
    $("open").hidden = !launcher;
    if (change || removal) {
      const others = (plan: typeof change, verb: string) =>
        steps(plan?.text ?? "")
          .filter((step) => step.verb === verb && step.name !== name)
          .map((step) => step.name);
      const added = others(change, "Installing");
      const removed = others(change, "Purging");
      along = others(removal, "Purging");
      const total = added.reduce((n, other) => n + (all.get(other)?.size ?? 0), item.size);
      const failed = [change, removal].find((plan) => plan && !plan.ok);
      $("plan").textContent = failed
        ? reason(failed.text)
        : [
            added.length ? `Also installs ${list(added)}, ${size(total)} in all.` : "",
            removed.length ? `Also removes ${list(removed)}.` : "",
            along.length ? `Removing it also removes ${list(along)}.` : "",
          ]
            .filter(Boolean)
            .join(" ");
    }
  } catch (error) {
    if (current === version) inform((error as Error).message, true);
  }
}
function reveal(name: string) {
  if (!row_for(name)) {
    view = "all";
    input.value = "";
    render();
  }
  row_for(name)?.focus({ preventScroll: true });
  void inspect(name);
}

let loading: Promise<void> | undefined;
async function load() {
  if (busy) return;
  return (loading ??= (async () => {
    try {
      const [entries, updates] = await Promise.all([
        query<Entry>("/list"),
        query<Entry>("/updates"),
      ]);
      all = packages(entries, updates);
      loaded = true;
      render();
      if (selected && all.has(selected)) void inspect(selected);
      else if (selected) hide();
    } finally {
      loading = undefined;
    }
  })());
}

// Follow one apk command to its end, and return its messages if it worked.
async function follow(text: string, label: string) {
  await loading;
  busy = true;
  bar.hidden = true;
  inform(label + "…");
  render();
  for (const id of ["apply", "remove"]) $(id).disabled = true;
  try {
    const response = await request("/change", text);
    const read = reader((done, total) => {
      bar.hidden = false;
      bar.value = total ? done / total : 0;
    });
    const decoder = new TextDecoder();
    const stream = response.body!.getReader();
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      read.push(decoder.decode(value, { stream: true }));
    }
    const result = read.end();
    if (!result.ok) throw Error(reason(result.text) || "apk stopped before it finished");
    return result.text;
  } finally {
    busy = false;
    bar.hidden = true;
  }
}
async function change(text: string, label: string, done: string) {
  if (busy) return;
  let problem: string | undefined;
  try {
    await follow(text, label);
  } catch (error) {
    problem = (error as Error).message;
  }
  await load().catch(console.warn);
  // apk succeeds without updating a package that was added at one version.
  const [verb, name] = text.split(" ");
  const kept = [...all.values()].filter(
    (item) => verb === "upgrade" && item.update && (!name || item.name === name),
  );
  if (kept.length)
    problem ??= "apk kept the installed version of " + list(kept.map((item) => item.name));
  inform(problem ?? done, !!problem);
}
async function refresh() {
  if (busy) return;
  let problem = false;
  try {
    await follow("update", "Checking for updates");
  } catch (error) {
    console.warn(error);
    problem = true;
  }
  await load();
  if (problem) inform("Can’t reach the package server. Showing what’s known here.", true);
  else summary();
}

async function remove() {
  const name = selected;
  if (!name || $("remove").disabled) return;
  // Taking other packages along deserves a second look.
  if (along.length) {
    const question = "Remove " + list([name, ...along]) + "?";
    const choice = await decide(panel.querySelector("header")!, question, "Remove");
    if (choice !== "action") return;
  }
  await change("del " + name, "Removing " + name, "Removed " + name);
}
function apply() {
  const item = selected && all.get(selected);
  if (!item || $("apply").hidden || $("apply").disabled) return;
  if (item.installed)
    void change("upgrade " + item.name, "Updating " + item.name, "Updated " + item.name);
  else void change("add " + item.name, "Installing " + item.name, "Installed " + item.name);
}
async function open() {
  if (!launcher) return;
  const result = await output("/open", launcher);
  if (!result.ok) inform("Cannot open " + selected, true);
}
$("apply").onclick = apply;
$("remove").onclick = () => void remove();
$("open").onclick = () => void open();
$("close").onclick = hide;
$("upgrade").onclick = () => void change("upgrade", "Updating", "Everything is up to date");
for (const button of views)
  button.onclick = () => {
    view = button.dataset.view!;
    render();
    if (selected && !row_for()) hide();
  };

document.addEventListener("keydown", (event) => {
  if (
    event.key === "Escape" &&
    selected &&
    !document.querySelector(".decision, :popover-open") &&
    !(event.target === input && input.value)
  ) {
    event.preventDefault();
    hide();
  }
});
input.onkeydown = (event) => {
  if (event.key !== "ArrowDown" && event.key !== "Enter") return;
  const button = row_for() ?? body.querySelector("button");
  if (!button) return;
  event.preventDefault();
  button.focus();
  if (event.key === "Enter" && !selected) button.click();
};
input.addEventListener("input", () => {
  if (selected && !row_for()) {
    selected = undefined;
    version++;
    panel.hidden = true;
    highlight();
  }
});

command(document, { label: "Filter packages", run: () => input.select() });
command(document, {
  label: "Check for updates",
  enabled: () => !busy,
  run: () => void refresh(),
});
command(document, {
  label: "Update all packages",
  enabled: () => !busy && [...all.values()].some((item) => item.update),
  run: () => $("upgrade").onclick!(new PointerEvent("click")),
});
const actions = (name: () => string | undefined) => [
  {
    get label() {
      return $("apply").textContent + " " + name();
    },
    get menuLabel() {
      return $("apply").textContent!;
    },
    enabled: () => !!selected && !$("apply").hidden && !$("apply").disabled,
    run: apply,
  },
  {
    get label() {
      return "Open " + name();
    },
    menuLabel: "Open",
    enabled: () => !!selected && !$("open").hidden,
    run: () => void open(),
  },
  {
    get label() {
      return "Remove " + name();
    },
    menuLabel: "Remove",
    enabled: () => !!selected && !$("remove").hidden && !$("remove").disabled,
    run: () => void remove(),
  },
];
for (const action of actions(() => selected)) command(document, action);
command(document, { label: "Close details", enabled: () => !!selected, run: hide });
contextMenu(body, (target) => {
  const name = target.closest<HTMLElement>("tr[data-name]")?.dataset.name;
  if (!name) return [];
  return name === selected
    ? actions(() => name)
    : [{ label: "Show details", run: () => void inspect(name) }];
});

try {
  const wanted = decodeURIComponent(location.hash.slice(1));
  await load();
  if (all.has(wanted)) reveal(wanted);
  await refresh();
  if (wanted && !all.has(wanted)) inform("There is no package called " + wanted, true);
  else if (wanted && !selected) reveal(wanted);
} catch (error) {
  inform((error as Error).message, true);
}
