// SPDX-License-Identifier: MIT
import { draggable, import_entry, inputs, move_entries, post } from "./drop.js";
import { decide, edit_name } from "../lib/inline.js";
import { contextMenu, showMenu } from "../lib/menu.js";
import { palette } from "../palette.js";
import { serve, type Listener, type LowlandView } from "../../display/display.js";
import { command, connectView, focusControl, focusView, session } from "../window.js";
import { listbox } from "../lib/listbox.js";
import { icon } from "../icons.js";

interface Entry {
  kind: string;
  owner: string;
  identity: string;
  modified?: Date;
  target: string;
  size: number;
  token: string;
  name: string;
}

interface Inspection {
  entry: Entry;
  listener?: Listener;
  view?: LowlandView;
}

const app = await session(palette);
const form = document.querySelector("form")!;
const path = form.querySelector("input")!;
const up = document.querySelector<HTMLButtonElement>("#up")!;
const list = document.getElementById("list")!;
const status = document.querySelector("output")!;
const aside = document.querySelector("aside")!;
const preview = document.getElementById("preview")!;
const progress = document.getElementById("progress")!;
const name = document.getElementById("name")!;
const edit = document.querySelector<HTMLButtonElement>("#edit")!;
const narrow = matchMedia("(max-width: 479px)");
const preview_toggle = document.querySelector<HTMLButtonElement>("#show-preview")!;
const touch = matchMedia("(pointer: coarse)");
preview_toggle.ariaPressed = String(touch.matches);
function tapped(event: MouseEvent | KeyboardEvent) {
  return (
    touch.matches ||
    (typeof PointerEvent !== "undefined" &&
      event instanceof PointerEvent &&
      event.pointerType === "touch")
  );
}
function preview_enabled() {
  return preview_toggle.ariaPressed === "true";
}
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const relative_time = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const absolute_time = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });
const short_date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
// Recent changes read as relative times. Older ones and clock skew show a date.
function when(date: Date, now = new Date()) {
  const seconds = (now.getTime() - date.getTime()) / 1000;
  if (seconds < -60) return short_date.format(date);
  if (seconds < 60) return relative_time.format(0, "second");
  if (seconds < 3600) return relative_time.format(-Math.floor(seconds / 60), "minute");
  const day = (time: Date) => Date.UTC(time.getFullYear(), time.getMonth(), time.getDate());
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return relative_time.format(-Math.floor(seconds / 3600), "hour");
  if (days < 7) return relative_time.format(-days, "day");
  return short_date.format(date);
}
function modified_field(date?: Date) {
  const el = field("modified", "");
  if (!date) return el;
  const time = document.createElement("time");
  time.dateTime = date.toISOString();
  time.textContent = when(date);
  time.title = absolute_time.format(date);
  el.append(time);
  return el;
}
let directory = "";
let entries: Entry[] = [];
let visible: Entry[] = [];
let busy = false;
function set_busy(value: boolean) {
  busy = value;
  list.ariaBusy = String(value);
}

let show_hidden = false;
let timer: number | undefined;
let current: Inspection | undefined;
let destination: Promise<string | undefined> | undefined;

function label(token: string) {
  try {
    return decodeURIComponent(token);
  } catch {
    return token;
  }
}

function size(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return Number(bytes.toFixed(1)) + " " + units[i];
}

async function request(url: string, body?: string) {
  const response = await fetch(url, body === undefined ? {} : { method: "POST", body });
  const text = await response.text();
  if (!response.ok) throw Error(text);
  return text;
}

function message(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

function error(reason: unknown) {
  status.classList.add("error");
  status.title = status.textContent = message(reason);
}

function dismiss() {
  clearTimeout(timer);
  const previous = current;
  current = undefined;
  previous?.listener?.close();
  previous?.view?.close();
  aside.hidden = true;
}

function back() {
  dismiss();
  if (!narrow.matches) preview_toggle.ariaPressed = "false";
  focusControl(list);
}

function editable(entry?: Entry) {
  return entry?.kind === "f" && entry.size <= 4 * 1024 * 1024;
}

function describe(entry: Entry) {
  name.textContent = name.title = entry.name;
  edit.disabled = !editable(entry);
}

// An inspection has its own display. Closing it also rejects late arrivals
// from a previous selection, without moving another app's iframe.
async function inspect(entry: Entry) {
  if (current?.entry === entry) {
    if (current.view) focusView(current.view);
    return;
  }
  dismiss();
  const job: Inspection = { entry };
  const base = directory;
  current = job;
  aside.hidden = false;
  preview.hidden = true;
  progress.hidden = false;
  progress.textContent = "Opening…";
  describe(entry);
  if (narrow.matches) document.getElementById("back")!.focus();
  try {
    const listener = await serve(app, (view) => {
      if (job !== current || job.view) return view.close();
      job.listener?.close();
      job.view = view;
      view.frame.title = entry.name;
      // Preview follows links in place. Reconcile the list and Edit target
      // against the directory that launched it, even after crossing folders.
      // The server has one working directory. Apply /cd requests in click order.
      let sync = Promise.resolve();
      connectView(view, app, (message) => {
        if (current !== job || message.type !== "title" || typeof message.resource !== "string")
          return;
        const relative = message.resource;
        const split = relative.lastIndexOf("/") + 1;
        const folder = base + "/" + encodeURIComponent(relative.slice(0, split));
        const file = relative.slice(split) || entry.name;
        name.textContent = name.title = view.frame.title = file;
        edit.disabled = true;
        sync = sync.then(() => {
          if (current === job && view.frame.title === file)
            return load(folder, false, { job, file });
        });
      });
      preview.replaceChildren(view);
      progress.hidden = true;
      preview.hidden = false;
      view.closed.then(() => {
        if (job === current) back();
      });
    });
    if (job !== current) return listener.close();
    job.listener = listener;
    await request("/preview", listener.address + "\n" + entry.token);
  } catch (reason) {
    if (job !== current) return;
    back();
    error(reason);
  }
}

function refresh_on_return() {
  // A shell or editor can change this directory. Re-read it once on return,
  // preserving selection and leaving the control the user picked alone.
  if (!current) void load(undefined, false);
}

async function launch(
  action: "edit" | "shell" | "open",
  entry = current?.entry ?? choices.current,
) {
  const token = action === "shell" ? "" : entry?.token;
  if (token === undefined) return;
  // Leave inspection when handing off to an editor. A snapshot would go stale.
  if (action === "edit") back();
  try {
    destination ??= app.destination();
    await request("/" + action, ((await destination) ?? "") + "\n" + token);
    if (action === "edit" || action === "shell")
      addEventListener("focus", refresh_on_return, { once: true });
  } catch (reason) {
    error(reason);
  }
}

function movable(entry: Entry) {
  return entry.kind !== "-" || !!entry.target;
}

function describe_selection(count: number) {
  clearTimeout(timer);
  status.classList.remove("error");
  status.removeAttribute("title");
  status.textContent =
    count > 1
      ? count.toLocaleString() + " selected"
      : visible.length.toLocaleString() + (visible.length === 1 ? " item" : " items");
}

function field(name: string, value: string) {
  const el = document.createElement("small");
  el.className = name;
  el.textContent = value;
  return el;
}

const choices = listbox<Entry>(list, {
  label: (entry) => entry.name,
  selectable: movable,
  activate(entry, event) {
    if (busy || entry.kind === "-") return;
    // Enter opens like a double-click. A tap opens anything it cannot preview.
    const folder = entry.kind === "d";
    const open =
      event instanceof KeyboardEvent || (tapped(event) && (folder || !preview_enabled()));
    if (open) return void (folder ? load(entry.token) : launch("open", entry));
    if (folder) dismiss();
    else if (preview_enabled() && current?.entry !== entry) void inspect(entry);
  },
  change: describe_selection,
  navigate(entry) {
    if (!preview_enabled() || current?.entry === entry || narrow.matches) return;
    if (entry.kind === "-" || entry.kind === "d") dismiss();
    else timer = window.setTimeout(() => void inspect(entry), 110);
  },
  render(row, entry, i) {
    const folder = entry.kind === "d";
    if (entry.kind !== "-")
      row.ondblclick = (event) => {
        // The first tap already opened it.
        if (busy || event.shiftKey || event.metaKey || event.ctrlKey) return;
        if (tapped(event) && (folder || !preview_enabled())) return;
        void (folder ? load(entry.token) : launch("open", entry));
      };
    row.classList.toggle("folder", folder);
    if (entry.kind === "-") row.ariaDisabled = "true";
    const title = document.createElement("span");
    title.textContent = entry.name;
    if (entry.target) title.append(field("target", " → " + entry.target));
    const detail = document.createElement("small");
    if (folder) detail.append(icon("forward"));
    else if (entry.kind !== "-") detail.textContent = size(entry.size);
    row.ariaLabel = entry.name;
    const metadata = [
      detail.textContent,
      entry.modified && "modified " + absolute_time.format(entry.modified),
      entry.owner && "UID:GID " + entry.owner,
    ].filter(Boolean);
    if (entry.target) metadata.unshift("→ " + entry.target);
    row.ariaDescription = metadata.join(", ");
    row.title = [entry.name, ...metadata].join("  ");
    row.append(icon(folder ? "files" : "document"), title, modified_field(entry.modified), detail);
    if (movable(entry)) {
      draggable(row, app, () => {
        if (busy) return;
        const indices = choices.group(i);
        const items = indices.map((index) => visible[index]!);
        return {
          rows: indices.map((index) => list.children[index]!),
          label: items.length > 1 ? items.length + " items" : entry.name,
          move: (to, copy, progress) => transfer(items, to, copy, progress),
        };
      });
    }
  },
});

function render(keep?: string) {
  visible = entries.filter((entry) => show_hidden || !entry.name.startsWith("."));
  choices.set(
    visible,
    visible.findIndex((entry) => entry.token === keep),
  );
}

async function load(
  token?: string,
  focus = true,
  link?: { job: Inspection; file: string },
  received?: string,
) {
  if (busy && !link) return;
  set_busy(true);
  const keep =
    token === ".." ? directory.split("/").pop() : !token ? choices.current?.token : undefined;
  try {
    const result = token ? await request("/cd", token) : await request("/list");
    if (!link && received === undefined) dismiss();
    const lines = result.split("\n");
    lines.pop();
    directory = lines.shift()!;
    path.value = label(directory);
    up.disabled = directory === "/";
    document.title = path.value === "/root" ? "Files" : path.value;
    app.title(document.title, "files", path.value);
    entries = lines.map((line) => {
      const [kind, bytes, owner, time, identity, target, token] = line.split("\t");
      const modified = time ? new Date(Number(time) * 1000) : undefined;
      return {
        kind: kind!,
        size: Number(bytes),
        owner: owner!,
        identity: identity!,
        modified,
        target: label(target!),
        token: token!,
        name: label(token!),
      };
    });
    entries.sort(
      (a, b) => Number(b.kind === "d") - Number(a.kind === "d") || order.compare(a.name, b.name),
    );
    const linked =
      link &&
      current === link.job &&
      current.view?.frame.title === link.file &&
      entries.find((entry) => entry.name === link.file);
    if (linked && link) {
      link.job.entry = linked;
      describe(linked);
      if (linked.name.startsWith(".")) show_hidden = true;
    }
    const added =
      received && !current ? entries.find((entry) => entry.name === received) : undefined;
    render(added?.token ?? (linked ? linked.token : keep));
    if (focus) list.focus();
  } catch (reason) {
    error(reason);
  } finally {
    set_busy(false);
  }
}

function show_preview(entry: Entry | undefined) {
  preview_toggle.ariaPressed = "true";
  if (entry && entry.kind !== "-" && entry.kind !== "d") void inspect(entry);
}
const toggle_preview = {
  get label() {
    return preview_enabled() ? "Hide preview pane" : "Show preview pane";
  },
  enabled: () => !busy,
  run() {
    if (preview_enabled()) {
      preview_toggle.ariaPressed = "false";
      back();
    } else {
      list.focus();
      show_preview(choices.selected.length === 1 ? choices.current : undefined);
    }
  },
};
preview_toggle.onclick = () => toggle_preview.run();
command(document, toggle_preview);

document.addEventListener("keydown", (event) => {
  // WebKit can deliver the first key to the document while activating a pane.
  if (event.target === document.body) choices.keydown(event);
  else if (event.target !== list) return;
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    busy ||
    event.isComposing
  )
    return;
  switch (event.key) {
    case "ArrowRight":
      if (choices.current?.kind === "d") void load(choices.current.token);
      else show_preview(choices.current);
      break;
    case "Escape":
      if (!current) return;
      back();
      break;
    case "ArrowLeft":
    case "Backspace":
      if (current) back();
      else if (!up.disabled) void load("..");
      break;
    case " ":
      if (current) back();
      else show_preview(choices.current);
      break;
    default:
      return;
  }
  event.preventDefault();
});

function selection() {
  const selected = choices.selected;
  return selected.length ? selected : choices.current ? [choices.current] : [];
}

function subject(items: Entry[]) {
  return items.length === 1 ? items[0]!.name : items.length + " items";
}

function download(get: () => Entry[]) {
  return {
    get label() {
      return "Download " + subject(get());
    },
    menuLabel: "Download",
    enabled: () => !busy && get().length > 0 && get().every(movable),
    async run() {
      const entries = get();
      const first = entries[0]!;
      const archive = entries.length > 1 || first.kind === "d" || first.kind === "-";
      const title =
        entries.length === 1 ? first.name : label(directory).split("/").pop() || "files";
      set_busy(true);
      try {
        if (archive) status.textContent = "Creating archive…";
        const res = await fetch(archive ? "/archive" : "/download", {
          method: "POST",
          body: entries.map((item) => item.token).join("\n"),
        });
        if (!res.ok) throw Error(await res.text());
        const link = document.createElement("a");
        link.download = archive ? title + ".tar" : title;
        link.href = URL.createObjectURL(await res.blob());
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        describe_selection(choices.selected.length);
      } catch (reason) {
        error(reason);
      } finally {
        set_busy(false);
      }
    },
  };
}
command(
  aside,
  download(() => (current ? [current.entry] : [])),
);

function name_item(operation: "create" | "mkdir" | "rename", entry?: Entry) {
  if (busy) return;
  clearTimeout(timer);
  let label: HTMLElement;
  let draft: HTMLElement | undefined;
  const title = entry ? "Name" : operation === "mkdir" ? "New folder" : "New file";
  if (entry) {
    const row = list.children[visible.indexOf(entry)];
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    label = row.querySelector("span")!;
  } else {
    draft = document.createElement("div");
    draft.className = "new-item";
    label = document.createElement("span");
    draft.append(icon(operation === "mkdir" ? "files" : "document"), label);
    list.before(draft);
  }
  const input = edit_name(
    label,
    entry?.name ?? "",
    title,
    async (value) => {
      if (!value || value.includes("/") || value === "." || value === "..")
        throw Error("Enter a name without slashes.");
      if (entry?.name === value) {
        describe_selection(choices.selected.length);
        list.focus();
        return;
      }
      set_busy(true);
      try {
        const from = entry ? entry.token + "\n" + entry.identity + "\n" : "";
        await request("/" + operation, from + encodeURIComponent(value));
      } finally {
        set_busy(false);
      }
      draft?.remove();
      if (value.startsWith(".")) show_hidden = true;
      dismiss();
      await load(undefined, true, undefined, value);
      if (operation === "create" && choices.current?.name === value)
        void launch("edit", choices.current);
    },
    {
      focus: list,
      stem: entry?.kind !== "d",
      placeholder: title,
      invalid: error,
      cancel() {
        draft?.remove();
        describe_selection(choices.selected.length);
      },
    },
  );
  input.oninput = () => describe_selection(choices.selected.length);
}

async function remove_items(items: Entry[]) {
  if (busy || !items.length) return;
  const contents = items.some((item) => item.kind === "d" && !item.target)
    ? " and all contents"
    : "";
  const question = "Permanently delete " + subject(items) + contents + "?";
  const result = await decide(document.querySelector("footer")!, question, "Delete");
  if (result !== "action") return;
  set_busy(true);
  const errors: string[] = [];
  for (const entry of items) {
    try {
      await request("/delete", entry.token + "\n" + entry.identity);
      if (current?.entry.token === entry.token) dismiss();
    } catch (reason) {
      errors.push(entry.name + " · " + message(reason));
    }
  }
  set_busy(false);
  await load(undefined, true, undefined, "");
  if (errors.length) error(errors.join(" · "));
}

// The palette follows the selection. A secondary click can address another
// entry without loading it or losing the preview that is already open.
function entry_actions(targets: () => Entry[]) {
  function get() {
    const items = targets();
    return items.length === 1 ? items[0] : undefined;
  }
  const available = () => !busy && !!get() && get()!.kind !== "-";
  return [
    {
      get label() {
        return "Open " + get()?.name;
      },
      menuLabel: "Open",
      enabled: available,
      run: () => launch("open", get()),
    },
    {
      get label() {
        return "Edit " + get()?.name;
      },
      menuLabel: "Edit",
      enabled: () => !busy && editable(get()),
      run: () => launch("edit", get()),
    },
    {
      get label() {
        return "Rename " + get()?.name;
      },
      menuLabel: "Rename",
      shortcut: "F2",
      enabled: () => !busy && !!get()?.identity && movable(get()!),
      run: () => name_item("rename", get()),
    },
    download(targets),
    {
      get label() {
        return "Delete " + subject(targets());
      },
      menuLabel: "Delete",
      shortcut: "Del",
      enabled: () =>
        !busy && targets().length > 0 && targets().every((item) => item.identity && movable(item)),
      run: () => remove_items(targets()),
    },
  ];
}
const item_actions = entry_actions(selection);
for (const action of item_actions) command(list, action);
list.addEventListener("keydown", (event) => {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.isComposing
  )
    return;
  if (event.key === "Delete" && !choices.selected.length) return;
  const action = item_actions.find(
    (item) => "shortcut" in item && item.shortcut === (event.key === "Delete" ? "Del" : event.key),
  );
  if (action?.enabled()) {
    event.preventDefault();
    void action.run();
  }
});
command(aside, {
  get label() {
    return "Open " + name.textContent;
  },
  enabled: () => !busy && !!current,
  run: () => launch("open"),
});
document.getElementById("open")!.onclick = () => void launch("open");
command(aside, {
  get label() {
    return "Edit " + name.textContent;
  },
  enabled: () => !busy && !!current && !edit.disabled,
  run: () => launch("edit"),
});
const shell = { label: "Shell here", enabled: () => !busy, run: () => launch("shell") };
const refresh = { label: "Refresh", enabled: () => !busy, run: () => load() };
command(document, { label: "Back to files", enabled: () => !!current, run: back });
command(document, {
  label: "Go to directory",
  enabled: () => !busy,
  run() {
    if (current && narrow.matches) back();
    path.focus();
    path.select();
  },
});
command(list, {
  label: "Parent directory",
  enabled: () => !up.disabled && !busy,
  run: () => up.click(),
});
const hidden = {
  get label() {
    return show_hidden ? "Hide hidden files" : "Show hidden files";
  },
  enabled: () => !busy && (!current || !narrow.matches),
  run() {
    show_hidden = !show_hidden;
    if (current && !show_hidden && current.entry.name.startsWith(".")) back();
    render(choices.current?.token);
  },
};
// Dragging targets a folder, the parent button, or the displayed directory.
// Selecting or opening a row before drop would change that destination.
const browser = document.getElementById("browser")!;
let highlighted: HTMLElement | undefined;
let previous_status = "";
function clear_drop() {
  if (!highlighted) return;
  highlighted.removeAttribute("data-drop");
  highlighted = undefined;
  status.textContent = previous_status;
}

function destination_at(target: Element) {
  const folder = target.closest<HTMLElement>('[role="option"].folder');
  const parent = !up.disabled && up.contains(target);
  const entry = folder && visible[Array.prototype.indexOf.call(list.children, folder)];
  const token = parent ? ".." : entry?.token;
  return {
    element: parent ? up : (folder ?? list),
    path: token ? directory.replace(/\/$/, "") + "/" + token : directory,
    title: parent ? "parent directory" : (entry?.name ?? label(directory)),
  };
}

function highlight(target: ReturnType<typeof destination_at>, action: string) {
  if (highlighted === target.element && status.textContent === action + " to " + target.title)
    return;
  clear_drop();
  highlighted = target.element;
  highlighted.dataset.drop = "";
  previous_status = status.textContent;
  status.textContent = action + " to " + target.title;
}
app.onDrag((event) => {
  const copy = event.kind === "file-copy";
  if (event.phase === "leave" || (!copy && event.kind !== "file") || busy) return clear_drop();
  const node = document.elementFromPoint(event.x, event.y);
  if (!node || !browser.contains(node)) return clear_drop();
  const target = destination_at(node);
  const dragged = list.querySelector("[data-dragging]");
  if (dragged && (target.element.hasAttribute("data-dragging") || target.element === list))
    return clear_drop();
  if (event.phase === "over") {
    highlight(target, copy ? "Copy" : "Move");
    return;
  }
  clear_drop();
  if (event.reply) void receive(event.reply, target.path, copy);
});
browser.ondragover = (event) => {
  const data = event.dataTransfer!;
  if (!data.types.includes("Files")) return;
  event.preventDefault();
  data.dropEffect = busy ? "none" : "copy";
  if (!busy) highlight(destination_at(event.target as Element), "Copy");
};
browser.ondragleave = (event) => {
  if (!(event.relatedTarget instanceof Node) || !browser.contains(event.relatedTarget))
    clear_drop();
};
// Each entry is independent. A collision leaves that item behind and the
// remaining items still get a chance to move. Refresh each pane only once.
async function transfer(
  items: Entry[],
  to: string,
  copy: boolean,
  progress: (name: string) => void,
) {
  if (to === directory) throw Error("Already here");
  const prefix = directory.replace(/\/$/, "") + "/";
  if (items.some((entry) => to === prefix + entry.token))
    throw Error("Cannot drop onto the selection");
  const errors: string[] = [];
  let received = "",
    moved = 0,
    copied = 0;
  // A local drop already holds the receiving pane busy until it refreshes.
  const same_pane = busy;
  set_busy(true);
  try {
    for (const entry of items) {
      try {
        if (items.length > 1) progress(entry.name);
        if ((await post(copy ? "copy" : "move", to + "\n" + entry.token)) === "Copied") copied++;
        else {
          moved++;
          if (current?.entry.token === entry.token) dismiss();
        }
        received = entry.name;
      } catch (reason) {
        errors.push(entry.name + " · " + message(reason));
      }
    }
  } finally {
    set_busy(same_pane);
  }
  if (moved && !same_pane) await load(undefined, false, undefined, "");
  return { received, moved, copied, errors };
}

async function receive(data: MessagePort | DataTransfer | FileList, to: string, copy = false) {
  if (busy) return;
  set_busy(true);
  clearTimeout(timer);
  const base = directory;
  let received = "";
  let moved = 0,
    copied = 0;
  let errors: string[] = [];
  status.classList.remove("error");
  status.removeAttribute("title");
  try {
    if (data instanceof MessagePort) {
      const action = copy ? "Copying" : "Moving";
      status.textContent = action + "…";
      ({ received, moved, copied, errors } = await move_entries(data, to, copy, (name) => {
        status.textContent = action + " " + name;
      }));
    } else {
      const files = data instanceof DataTransfer ? inputs(data) : Array.from(data);
      if (!files.length) throw Error("No readable files");
      for (const file of files) {
        try {
          await import_entry(file, to, (name) => {
            status.textContent = "Copying " + name;
          });
          received = file.name;
          copied++;
        } catch (reason) {
          errors.push(file.name + " · " + message(reason));
        }
      }
    }
  } catch (reason) {
    errors.push(message(reason));
  } finally {
    set_busy(false);
  }
  if (base !== directory) return;
  const count = moved + copied;
  if (count) {
    if (base === to && received.startsWith(".")) show_hidden = true;
    await load(undefined, false, undefined, base === to ? received : "");
  }
  const parts = [];
  if (moved) parts.push(count === 1 ? "Moved " + received : moved + " moved");
  if (copied) parts.push(count === 1 ? "Copied " + received : copied + " copied");
  if (copied && data instanceof MessagePort && !copy)
    parts.push(copied === 1 ? "Original kept" : "Originals kept");
  if (errors.length) error([...parts, ...errors].join(" · "));
  else status.textContent = parts.join(" · ");
}
browser.ondrop = (event) => {
  const data = event.dataTransfer!;
  if (!data.types.includes("Files")) return;
  event.preventDefault();
  clear_drop();
  void receive(data, destination_at(event.target as Element).path);
};
const picker = document.querySelector<HTMLInputElement>("#import")!;
picker.onchange = () => {
  if (picker.files?.length) void receive(picker.files, directory);
  picker.value = "";
};
const upload = { label: "Import files…", enabled: () => !busy, run: () => picker.click() };

const new_items = [
  { label: "New file", enabled: () => !busy, run: () => name_item("create") },
  { label: "New folder", enabled: () => !busy, run: () => name_item("mkdir") },
  upload,
];
const add = document.getElementById("add")!;
add.onclick = () => showMenu(add, new_items);
const directory_actions = [...new_items, shell, refresh, hidden];
for (const action of directory_actions) command(document, action);
contextMenu(list, (target) => {
  const row = target.closest('[role="option"]');
  if (!row) return directory_actions;
  const index = Array.prototype.indexOf.call(list.children, row);
  const items = choices.group(index).map((i) => visible[i]!);
  return entry_actions(() => items);
});
up.onclick = () => void load("..");
document.getElementById("back")!.onclick = back;
document.getElementById("shell")!.onclick = () => void launch("shell");
edit.onclick = () => void launch("edit");
form.onsubmit = (e) => {
  e.preventDefault();
  void load(encodeURIComponent(path.value));
};
path.onkeydown = (e) => {
  if (e.key === "Escape") {
    path.value = label(directory);
    render(choices.current?.token);
    list.focus();
  }
};
app.onFocus(() => {
  if (current?.view && narrow.matches) focusView(current.view);
  else list.focus();
});
await load();
