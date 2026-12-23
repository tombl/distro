// SPDX-License-Identifier: MIT
import { palette } from "../palette.js";
import { command, session } from "../window.js";
import { data_table } from "../lib/table.js";
import { decide } from "../lib/inline.js";
import { contextMenu } from "../lib/menu.js";

const input = document.querySelector("input")!;
const body = document.querySelector("tbody")!;
const panel = document.querySelector("aside")!;
const resume = document.querySelector<HTMLButtonElement>("#resume")!;
const end = document.querySelector<HTMLButtonElement>("#end")!;
const close = document.querySelector<HTMLButtonElement>("#close")!;
const notice = document.getElementById("notice")!;
const app = await session(palette);
app.title("Processes", "system");
app.onFocus(() => input.focus());

interface Task {
  key: string;
  pid: string;
  ticks: number;
  name: string;
  parent: string;
  command: string;
  can_end: boolean;
}
const states: Record<string, string> = {
  S: "Sleeping",
  R: "Running",
  D: "Waiting",
  T: "Stopped",
  t: "Traced",
  Z: "Zombie",
  I: "Idle",
  X: "Dead",
};
let tasks = new Map<string, Task>();
let selected: Task | undefined;
let previous_time = 0;
let timer: number | undefined;
let pending = false;
let details_version = 0;

function inform(text = "", failed = false) {
  notice.hidden = !text;
  notice.classList.toggle("error", failed);
  notice.textContent = text;
}

function current(task: Task) {
  return tasks.get(task.pid)?.key === task.key;
}

function row_for(task?: Task) {
  return task && body.querySelector<HTMLButtonElement>(`[data-key="${task.key}"] button`);
}

function highlight() {
  const active = row_for(selected);
  for (const button of body.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button === active));
    button.tabIndex = button === (active ?? body.querySelector("button")) ? 0 : -1;
  }
}

function hide() {
  const previous = row_for(selected);
  selected = undefined;
  panel.hidden = true;
  details_version++;
  highlight();
  if (previous) previous.focus({ preventScroll: true });
  else input.focus();
}

async function read(path: string, task?: Task) {
  const res = await fetch(path, task ? { method: "POST", body: task.key } : undefined);
  const result = await res.text();
  if (!res.ok) throw Error(result || "Unable to read processes");
  return result;
}

function field(id: string, text: string) {
  const el = document.getElementById(id)!;
  if (el.textContent !== text) el.textContent = text;
}

async function inspect(task: Task) {
  const version = ++details_version;
  const changed = selected?.key !== task.key;
  selected = task;
  panel.hidden = false;
  end.hidden = !task.can_end;
  field("title", task.name + " · " + task.pid);
  field("command", task.command || "Kernel thread");
  const parent = tasks.get(task.parent);
  field("parent", parent ? parent.name + " · " + parent.pid : "—");
  if (changed) {
    inform();
    panel.querySelector("dl")!.scrollTop = 0;
    field("cwd", "…");
    field("files", "…");
    highlight();
  }
  try {
    const info = await read("/details", task);
    if (version !== details_version) return;
    const [cwd, ...open] = info.trimEnd().split("\n");
    field("cwd", cwd || "—");
    field("files", open.map((line) => line.replace("\t", "   ")).join("\n") || "—");
    if (changed) row_for(task)?.closest("tr")?.scrollIntoView({ block: "nearest" });
  } catch (reason) {
    if (version === details_version) inform((reason as Error).message, true);
  }
}

async function terminate(task: Task) {
  if (!task.can_end || !current(task)) return;
  const choice = await decide(
    panel.querySelector("header")!,
    "End " + task.name + " (PID " + task.pid + ")? Unsaved work may be lost.",
    "End process",
  );
  if (choice !== "action") return;
  try {
    await read("/end", task);
    inform("Sent SIGTERM to " + task.name + " · " + task.pid);
    if (resume.hidden) void refresh();
  } catch (reason) {
    inform((reason as Error).message, true);
  }
}
end.onclick = () => {
  if (selected) void terminate(selected);
};
close.onclick = hide;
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

const update = data_table(document.body, {
  column: 0,
  numeric: [2],
  descending: [2],
  keywords: (row) => tasks.get(row[0]!)!.command,
  decorate(tr, row, first) {
    const task = tasks.get(row[0]!)!;
    tr.dataset.key = task.key;

    const button = document.createElement("button");
    button.textContent = task.name;
    button.setAttribute("aria-description", "PID " + task.pid);
    button.title = task.command || task.name;
    const chosen = selected?.key === task.key;
    button.tabIndex = chosen || (!selected && first) ? 0 : -1;
    button.setAttribute("aria-pressed", String(chosen));
    tr.cells[1]!.replaceChildren(button);
    tr.onclick = (event) => {
      if (event.target !== button && !getSelection()?.isCollapsed) return;
      if (selected?.key === task.key) return hide();
      button.focus({ preventScroll: true });
      void inspect(task);
      tr.scrollIntoView({ block: "nearest" });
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

input.onkeydown = (event) => {
  if (event.key !== "ArrowDown" && event.key !== "Enter") return;
  const button = row_for(selected) ?? body.querySelector("button");
  if (!button) return;
  event.preventDefault();
  button.focus();
  if (event.key === "Enter" && !selected) button.click();
};
input.addEventListener("input", () => {
  if (selected && !row_for(selected)) hide();
});
command(document, { label: "Filter processes", run: () => input.select() });
command(document, {
  label: "Clear filter",
  enabled: () => !!input.value,
  run: () => {
    input.value = "";
    input.dispatchEvent(new Event("input"));
  },
});
command(document, {
  get label() {
    return "End " + selected?.name + " (PID " + selected?.pid + ")";
  },
  enabled: () => !!selected?.can_end && current(selected),
  run: () => end.click(),
});
command(document, { label: "Close details", enabled: () => !!selected, run: hide });
contextMenu(body, (target) => {
  const tr = target.closest<HTMLTableRowElement>("tr[data-key]");
  const task = tr && tasks.get(tr.dataset.key!.split(":")[0]!);
  if (!task) return [];
  return [
    { label: "Show details", run: () => inspect(task) },
    {
      label: "End process",
      enabled: () => task.can_end && current(task),
      run: () => {
        void inspect(task);
        return terminate(task);
      },
    },
  ];
});

resume.onclick = () => {
  resume.hidden = true;
  void refresh();
};
command(document, {
  get label() {
    return resume.hidden ? "Pause updates" : "Resume updates";
  },
  run() {
    if (!resume.hidden) return resume.click();
    clearTimeout(timer);
    resume.hidden = false;
  },
});

function display(text: string) {
  const lines = text.trimEnd().split("\n");
  const [now, hz] = lines.shift()!.split("\t").map(Number);
  const elapsed = (now! - previous_time) * hz!;
  const next = new Map<string, Task>();
  const rows = [["PID", "Name", "CPU", "State"]];
  for (const line of lines) {
    const [pid, start, ticks, parent, state, name, cmd, allowed] = line.split("\t") as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const key = pid + ":" + start;
    const task = {
      key,
      pid,
      ticks: Number(ticks),
      parent,
      name,
      command: cmd,
      can_end: allowed === "1",
    };
    next.set(pid, task);
    const last = tasks.get(pid);
    // One full core is 100%. Don't invent a rate for a new or recycled PID.
    const usage =
      last?.key === key && elapsed > 0
        ? Math.max(0, (100 * (task.ticks - last.ticks)) / elapsed)
        : undefined;
    rows.push([
      pid,
      name,
      usage === undefined ? "—" : Number(usage.toFixed(1)) + "%",
      states[state] ?? state,
    ]);
  }
  previous_time = now!;
  const focused = document.activeElement?.closest<HTMLTableRowElement>("tr[data-key]")?.dataset.key;
  tasks = next;
  if (selected && !current(selected)) {
    inform(selected.name + " · " + selected.pid + " exited");
    selected = undefined;
    panel.hidden = true;
    details_version++;
  }
  update(rows);
  if (focused) {
    const target = body.querySelector<HTMLButtonElement>(`[data-key="${focused}"] button`);
    (target ?? input).focus({ preventScroll: true });
  }
  if (selected) {
    if (row_for(selected)) void inspect(tasks.get(selected.pid)!);
    else hide();
  }
}
async function refresh() {
  if (pending || !resume.hidden) return;
  clearTimeout(timer);
  pending = true;
  try {
    const text = await read("/list");
    if (
      resume.hidden &&
      !document.querySelector(".decision, :popover-open") &&
      getSelection()?.isCollapsed
    )
      display(text);
  } catch (reason) {
    inform((reason as Error).message, true);
  } finally {
    pending = false;
    if (resume.hidden) timer = window.setTimeout(refresh, 2500);
  }
}
void refresh();
