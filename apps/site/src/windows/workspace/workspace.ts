// SPDX-License-Identifier: MIT
import { menu as command_menu, shell as start_shell, start } from "./applications.js";
import { LowlandView, serve } from "../../display/display.js";
import {
  command,
  connectView,
  focusControl,
  focusedFrame,
  focusView,
  guarded,
  requestClose,
  session,
} from "../window.js";
import { closeMenu, contextMenu, showMenu } from "../lib/menu.js";
import { edit_name, decide } from "../lib/inline.js";
import { icon } from "../icons.js";
import {
  arrange,
  axisFor,
  folded,
  gap,
  insert,
  leaves,
  remove,
  required,
  tiles,
  splitAt,
  swap,
  type Box,
  type Tree,
  type Split,
} from "./layout.js";

import { gesture, cancelDrag } from "./gesture.js";
import { spring, stop } from "./motion.js";
const host = await session(command_menu(() => display.address));
host.title("Workspaces");
const main = document.querySelector("main")!;
const nav = document.querySelector("nav")!;
type Workspace = {
  root: Tree;
  anchor: number;
  focus: number;
  zoom: boolean;
  name: string;
  tab: HTMLElement;
  label: HTMLButtonElement;
  pick: HTMLButtonElement;
  close: HTMLButtonElement;
  from?: number;
  automatic?: string;
  base?: string;
};
type Pane = {
  view: LowlandView;
  el: HTMLElement;
  caption: HTMLElement;
  zoom: HTMLButtonElement;
  title: string;
  identity?: string;
  directory?: string;
  glyph: string;
  box: Box;
  clipped?: Box;
  from?: number;
  owns_views?: boolean;
};
const panes = new Map<number, Pane>();
const spaces: Workspace[] = [];
let active: Workspace | undefined;
let serial = 0;
const bounds = () => ({ x: 0, y: 0, w: main.clientWidth, h: main.clientHeight });
const ids = (s: Workspace) => leaves(s.root);
const owner = (id: number) => spaces.find((s) => ids(s).includes(id));
const pane = (id: number) => panes.get(id)!;
function opened_by(id: number, ancestor: number) {
  for (let from = panes.get(id)?.from; from; from = panes.get(from)?.from)
    if (from === ancestor) return true;
  return false;
}
// Closing a terminal ends the programs it runs, so theirs is the unsaved work
// to ask about first. The terminal stays, as someone may cancel.
function close_pane(id: number) {
  const { view, owns_views } = pane(id);
  const asking = [...panes.keys()].filter(
    (i) => (i === id || (owns_views && opened_by(i, id))) && guarded(pane(i).view),
  );
  if (!asking.length) view.close();
  for (const i of asking) {
    requestClose(pane(i).view);
    select(owner(i)!, i);
  }
}
const single = (s: Workspace) => s.zoom || folded(s.root, bounds());
function button(text: string, action: () => void, glyph?: string) {
  const b = document.createElement("button");

  b.setAttribute("aria-label", text);
  if (glyph) {
    b.title = text;
    b.append(icon(glyph));
  } else b.textContent = text;
  b.onclick = action;
  return b;
}
function span(text: string) {
  const el = document.createElement("span");
  el.textContent = text;
  return el;
}
function middle(el: HTMLElement, action: () => void) {
  el.onmousedown = (e) => {
    if (e.button === 1) e.preventDefault();
  };
  el.onauxclick = (e) => {
    if (e.button === 1) {
      e.preventDefault();
      action();
    }
  };
}
function workspace(
  id: number,
  from?: number,
  index = from ? spaces.indexOf(owner(from)!) + 1 : spaces.length,
) {
  const tab = document.createElement("section");
  const label = button("", () => {
    if (active === s && s.zoom) {
      s.zoom = false;
      select(s);
    } else if (active === s && !pick.hidden && folded(s.root, bounds())) views(s);
    else select(s);
  });
  const pick = button(
    "Panes",
    () => {
      select(s, s.focus, false);
      views(s);
    },
    "down",
  );
  const s: Workspace = {
    root: id,
    anchor: id,
    focus: id,
    zoom: false,
    name: "",
    tab,
    label,
    pick,
    close: button("Close workspace", close, "close"),
    from,
  };
  label.className = "label";
  pick.className = "pick";
  async function close() {
    const all = ids(s);
    if (all.length > 1) {
      show_bar();
      const name = s.label.ariaLabel;
      const choice = await decide(
        document.querySelector("header")!,
        "Close all " + all.length + " panes in " + name + "?",
        "Close all",
      );
      if (choice !== "action") return;
    }
    for (const id of all) {
      if (owner(id) === s) close_pane(id);
    }
  }
  middle(tab, close);
  contextMenu(tab, () => {
    dismiss();
    return workspace_actions(() => s);
  });
  tab.onpointerenter = (e) => hover(s, e);
  // Firefox can leave the pointer over the same tab after a drop without
  // another pointerenter. Resume hover when the mouse next moves.
  tab.onpointermove = (e) => {
    if (!hoverTimer && !preview && s !== active) hover(s, e);
  };
  tab.onpointerleave = leave;
  label.onpointerdown = (e) => carry(e, s);
  tab.append(label, pick, s.close);

  spaces.splice(index, 0, s);
  nav.insertBefore(tab, spaces[index + 1]?.tab ?? null);
  return s;
}
function describe() {
  for (const s of spaces) {
    // Moving an older pane into this workspace must not rename it.
    const all = ids(s);
    if (!all.includes(s.anchor)) s.anchor = Math.min(...all);
    const first = pane(s.anchor);
    const base = s.name || first.identity || first.title;
    if (s.base !== base) {
      s.base = base;
      const used = new Set(
        spaces.filter((other) => other !== s).map((other) => other.name || other.automatic),
      );
      let candidate = base;
      for (let n = 2; used.has(candidate); n++) candidate = base + " " + n;
      s.automatic = candidate;
    }
    const name = s.name || s.automatic!;
    s.label.replaceChildren(icon(first.glyph), span(name));

    s.pick.hidden = all.length === 1;
    s.close.hidden = !s.pick.hidden;
    s.pick.setAttribute("aria-haspopup", "true");
    s.label.setAttribute("aria-label", name);
    s.tab.classList.toggle("selected", s === active);
    s.label.setAttribute("aria-pressed", String(s === active));
    s.pick.replaceChildren(String(all.length), icon(s.zoom ? "maximise" : "down"));
  }
}
function position(el: HTMLElement, b: Box) {
  Object.assign(el.style, {
    left: b.x + "px",
    top: b.y + "px",
    width: b.w + "px",
    height: b.h + "px",
  });
}
function screen(el: HTMLElement) {
  const r = el.getBoundingClientRect(),
    area = main.getBoundingClientRect();
  return { x: r.x - area.x, y: r.y - area.y, w: r.width, h: r.height };
}
function tile(p: Pane, b: Box, immediate = false) {
  const { el } = p;
  const start = !el.isConnected || el.hidden ? b : (p.clipped ?? screen(el));
  p.clipped = undefined;
  el.style.clipPath = "";
  el.style.translate = "";
  el.hidden = false;
  p.box = b;
  const carried = el.classList.contains("landing");
  if (immediate) stop(el);
  // Keep a returning live document at the final resolution throughout its flight.
  if (carried) position(el, b);
  spring(el, immediate ? b : start, b, (r, done) => {
    if (carried && !done) {
      el.style.transform = `translate(${r.x - b.x}px,${r.y - b.y}px) scale(${r.w / b.w},${r.h / b.h})`;
    } else {
      el.style.transform = "";
      el.classList.remove("landing");
      position(el, r);
    }
    el.toggleAttribute("data-moving", !done);
  });
}
function hide(p: Pane) {
  p.clipped = undefined;
  p.el.style.clipPath = "";
  stop(p.el);
  p.el.hidden = true;
  p.el.style.translate = "";
  p.el.style.transform = "";
  p.el.classList.remove("landing");
  p.el.removeAttribute("data-moving");
}
// Only change geometry and visibility. Moving an iframe in the DOM reloads its document.
const dividers = new Map<Split, HTMLElement>();
function layout(
  s: Workspace | null = active ?? null,
  lifted?: number,
  immediate = false,
  returning?: { node: Split; edge: number },
) {
  const stale = new Set(dividers.keys());
  const visible = new Set<number>();
  if (s) {
    const one = single(s);
    function show(id: number, b: Box) {
      const p = pane(id);
      visible.add(id);
      tile(p, b, immediate);
      p.el.classList.toggle("active", s!.focus === id);
      p.zoom.hidden = !s!.zoom && (one || typeof s!.root === "number");
      const label = s!.zoom ? "Restore layout" : "Maximise pane";
      if (p.zoom.getAttribute("aria-label") !== label) {
        p.zoom.title = label;
        p.zoom.setAttribute("aria-label", label);
        p.zoom.replaceChildren(icon(s!.zoom ? "restore" : "maximise"));
      }
    }
    if (one) show(s.focus, bounds());
    else {
      arrange(
        s.root,
        bounds(),
        show,
        (node, box, line) => {
          let bar = dividers.get(node);
          if (!bar) {
            bar = document.createElement("div");
            bar.className = "divider " + node.axis;
            main.append(bar);
            dividers.set(node, bar);
          }
          stale.delete(node);
          if (node !== returning?.node) stop(bar);
          position(bar, line);
          bar.onpointerdown = (e) => resize(e, node, box, bar);
        },
        returning,
      );
    }
  }
  for (const node of stale) {
    const el = dividers.get(node)!;
    stop(el);
    el.remove();
    dividers.delete(node);
  }
  for (const [id, p] of panes)
    if (lifted !== id && !visible.has(id) && !p.el.classList.contains("mini")) hide(p);
}
// A pane that opens or closes leaves the keyboard with an open menu or rename.
const choosing = () => !!document.querySelector(".palette, .popup, .inline-name");
function select(s: Workspace, id = s.focus, focus = true) {
  cancelDrag?.();
  dismiss(preview === s);
  const changed = active !== s;
  active = s;
  s.focus = id;
  nav.parentElement!.hidden = s.zoom;
  describe();
  layout();
  if (changed) s.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (focus && !choosing() && focusedFrame() !== pane(id).view.frame) focusView(pane(id).view);
}
function remove_workspace(s: Workspace) {
  const index = spaces.indexOf(s);
  spaces.splice(index, 1);
  s.tab.remove();
  if (active === s) active = (s.from && owner(s.from)) || spaces[index] || spaces.at(-1);
}
function extract(s: Workspace, id: number) {
  const rest = without(s, id);
  if (!rest) remove_workspace(s);
  else {
    s.root = rest.root;
    const all = ids(s);
    if (s.focus === id) {
      const from = pane(id).from;
      s.focus = from && all.includes(from) ? from : all.at(-1)!;
    }
    if (all.length === 1) s.zoom = false;
  }
}
function place(id: number, from?: number) {
  const s = from && owner(from);
  if (s && from && !single(s)) {
    const axis = axisFor(pane(from).box);
    if (axis) {
      s.root = insert(s.root, from, id, axis);
      return select(s, id);
    }
  }
  select(workspace(id, from));
}
function detach(id: number) {
  extract(owner(id)!, id);
  place(id);
}
function rename(s: Workspace) {
  dismiss();
  show_bar();
  s.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  const input = edit_name(
    s.label,
    s.name || s.automatic || "",
    "Workspace name",
    (value) => {
      s.name = value.trim();
      describe();
    },
    { placeholder: s.automatic },
  );
  input.maxLength = 60;
}
function toggle_zoom(s: Workspace, id: number, enter = true) {
  if (typeof s.root === "number" || (!s.zoom && folded(s.root, bounds()))) return;
  s.zoom = !s.zoom;
  select(s, id, enter);
}
// A maximised pane hides the bar that names and closes workspaces.
function show_bar() {
  if (active?.zoom) toggle_zoom(active, active.focus, false);
}
function workspace_actions(get: () => Workspace | undefined) {
  return [
    {
      label: "Rename workspace",
      menuLabel: "Rename",
      enabled: () => !!get(),
      run: () => rename(get()!),
    },
    {
      label: "Close workspace",
      menuLabel: "Close",
      enabled: () => !!get(),
      run: () => get()!.close.click(),
    },
  ];
}

function views(s: Workspace) {
  showMenu(
    s.pick,
    ids(s).map((id) => ({
      label: pane(id).title,
      icon: pane(id).glyph,
      current: id === s.focus,
      run: () => select(s, id),
    })),
  );
}
// One physical boundary drives both subtrees, including on cancellation.
// The split ratio only changes on release.
function resize(e: PointerEvent, node: Split, box: Box, bar: HTMLElement) {
  const k = node.axis,
    d = k === "x" ? "w" : "h",
    space = box[d] - gap;
  const start = screen(bar)[k] - box[k];
  const clamp = (n: number) =>
    Math.max(required(node.a)[d], Math.min(space - required(node.b)[d], n));
  const home = clamp(Math.round(node.ratio * space));
  let edge = start;
  function paint(value: number) {
    layout(active, undefined, true, { node, edge: value });
  }
  gesture(
    main,
    active?.label,
    e,
    () => {
      stop(bar);
      return {
        move(ev) {
          edge = clamp(start + (k === "x" ? ev.clientX - e.clientX : ev.clientY - e.clientY));
          paint(edge);
        },
        end(commit) {
          if (commit) node.ratio = edge / space;
          else spring(bar, point(edge), point(home), ({ x }) => paint(x));
          if (active) pane(active.focus).view.frame.focus();
        },
      };
    },
    1,
  );
}
// Every article stays mounted at its normal layout size. Apply one workspace
// transform around a common origin, keeping each iframe mounted.
let hoverTimer = 0;
let dismissTimer = 0;
let preview: Workspace | undefined;
const card = document.createElement("div");
card.className = "card";
main.append(card);
card.hidden = true;
function dismiss(expand = false) {
  clearTimeout(hoverTimer);
  hoverTimer = 0;
  clearTimeout(dismissTimer);
  if (!preview) return;
  preview.tab.classList.remove("peek");
  for (const el of main.querySelectorAll<HTMLElement>(".mini")) {
    const from = expand ? screen(el) : undefined;
    el.inert = false;
    el.classList.remove("mini");
    el.style.removeProperty("--mini-scale");
    if (from) {
      el.classList.add("landing");
      const at = screen(el);
      el.style.translate = `${from.x - at.x}px ${from.y - at.y}px`;
    } else {
      el.style.transform = "";
      el.hidden = true;
    }
  }
  stop(card);
  preview = undefined;
  card.hidden = true;
  card.classList.remove("detached");
  ring.hidden = true;
}
function leave() {
  clearTimeout(hoverTimer);
  hoverTimer = 0;
  dismissTimer = window.setTimeout(() => {
    if (!cancelDrag) dismiss();
  }, 100);
}
card.onpointerenter = () => clearTimeout(dismissTimer);
card.onpointerleave = leave;
const ring = document.createElement("div");
ring.className = "ring";
ring.hidden = true;
main.append(ring);
card.onpointermove = (e) => {
  if (!preview || cancelDrag) return;
  const id = hitView(preview, e);
  const el = pane(id).el;
  const r = el.getBoundingClientRect();
  ring.hidden = ids(preview).length < 2;
  position(ring, { x: r.x, y: r.y, w: r.width, h: r.height });
};
function hover(s: Workspace, e: PointerEvent) {
  if (e.pointerType === "touch" || e.buttons || cancelDrag || document.querySelector(".popup"))
    return;
  clearTimeout(hoverTimer);
  hoverTimer = 0;
  clearTimeout(dismissTimer);
  if (preview === s) return;
  const switching = !!preview;
  dismiss();
  if (s !== active) hoverTimer = window.setTimeout(() => miniature(s), switching ? 80 : 300);
}
function miniature(s: Workspace, fromStage = false) {
  dismiss();
  if (!spaces.includes(s)) return;
  preview = s;
  const r = s.tab.getBoundingClientRect();
  const { w, h } = bounds();
  const width = r.width;
  const scale = (width - 12) / w;
  const left = r.left;
  const top = r.bottom - 1;
  position(card, { x: left, y: top, w: width, h: h * scale + 12 });
  card.hidden = false;
  s.tab.classList.add("peek");
  const area = main.getBoundingClientRect();
  const tiles = new Map<HTMLElement, Box>();
  function show(id: number, b: Box) {
    const p = pane(id);
    stop(p.el);
    position(p.el, b);
    p.box = b;
    p.el.hidden = false;

    p.el.inert = true;
    p.el.classList.add("mini");
    tiles.set(p.el, b);
  }
  if (single(s)) show(s.focus, bounds());
  else arrange(s.root, bounds(), show);
  // One projection for the entire card. Its hit surface stays at full size.
  const target = { x: left + 6 - area.x, y: top + 6 - area.y, w: w * scale, h: h * scale };
  const start = fromStage ? bounds() : { ...target, y: target.y - 1 };
  spring(card, start, target, (b) => {
    const k = b.w / w;
    card.style.setProperty(
      "--card",
      `translate(${b.x - target.x}px,${b.y - target.y}px) scale(${k / scale})`,
    );
    for (const [el, box] of tiles) {
      el.style.setProperty("--mini-scale", String(k));
      el.style.transform = `translate(${b.x + box.x * (k - 1)}px,${b.y + box.y * (k - 1)}px) scale(${k})`;
    }
  });
}
function hitView(s: Workspace, e: MouseEvent) {
  return (
    ids(s).find((id) => {
      const r = pane(id).el.getBoundingClientRect();
      return (
        e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom
      );
    }) ?? s.focus
  );
}
card.onclick = (e) => {
  if (preview) select(preview, hitView(preview, e));
};
card.onpointerdown = (e) => {
  if (preview) carry(e, preview, hitView(preview, e));
};
nav.onscroll = () => {
  if (!cancelDrag) dismiss();
};
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    cancelDrag?.();
    dismiss();
  }
});
addEventListener("blur", () => {
  cancelDrag?.();
  dismiss();
});

function without(s: Workspace, id: number): Workspace | undefined {
  const root = remove(s.root, id);
  if (root !== undefined) return { ...s, root };
}
const point = (x: number) => ({ x, y: 0, w: 0, h: 0 });
function slide(
  el: HTMLElement,
  origin: number,
  target: number,
  start = el.getBoundingClientRect().left,
) {
  spring(el, point(start), point(target), ({ x }, done) => {
    el.style.translate = done && target === origin ? "" : x - origin + "px";
  });
}
// Hit-test the unsplit layout so a moving boundary cannot change the target.
function carry(e: PointerEvent, s: Workspace, member?: number) {
  if (member === undefined && spaces.length === 1) return;
  if (e.button !== 0 || e.ctrlKey || cancelDrag || (!member && e.pointerType === "touch")) return;
  clearTimeout(hoverTimer);
  clearTimeout(dismissTimer);
  hoverTimer = 0;
  const id = member ?? s.focus;
  const p = pane(id);
  const grip = p.el.getBoundingClientRect();
  const fraction = Math.max(0.06, Math.min(0.94, (e.clientX - grip.left) / grip.width));
  const gripY = (e.clientY - grip.top) / grip.height;

  gesture(main, active?.label, e, () => {
    const from = spaces.indexOf(s);
    const slots = spaces.map(({ tab }) => {
      const r = tab.getBoundingClientRect();
      const offset = parseFloat(tab.style.translate) || 0;
      return new DOMRect(r.left - offset, r.top, r.width, r.height);
    });
    const heldX = s.tab.getBoundingClientRect().left - slots[from]!.left;
    const r = slots[from]!;
    const thresholds = slots
      .filter((_, i) => i !== from)
      .map((slot) => slot.left + slot.width / 2 - (slot.left > r.left ? r.width + 4 : 0));
    const stage = main.getBoundingClientRect();
    const whole = member === undefined;
    const incoming = whole ? s.root : id;
    const home = active === s && whole ? (spaces[from - 1] ?? spaces[from + 1]) : active;
    const remaining = without(s, id);
    let target: Workspace | undefined, base: Workspace | undefined;
    let at = from;
    let timer = 0,
      waiting: Workspace | undefined;
    let commit: (() => void) | undefined;
    let lastZone = "";
    let dock_tree: Tree | undefined;
    const hole = document.createElement("div");
    hole.className = "drop";
    const dimensions = { ...p.box, x: 0, y: 0 };
    const add = document.querySelector<HTMLElement>("#add")!;
    const initialScroll = nav.scrollLeft;
    const displaced: Pane[] = [];
    const slots_preview = leaves(incoming).map(() => hole.cloneNode() as HTMLElement);
    function resetZone(retarget = false) {
      lastZone = "";
      hole.remove();
      if (!retarget)
        for (const slot of slots_preview) {
          stop(slot);
          slot.remove();
        }
      for (const item of displaced) tile(item, item.box);
      displaced.length = 0;
    }
    function destination(next?: Workspace) {
      if (next === target && next) return;
      resetZone();
      target = next;
      base = next === s ? remaining : next;
      if (base) base = { ...base, zoom: false };

      layout(base ?? null, id);
      for (const t of spaces)
        t.tab.classList.toggle("destination", t === target && target !== active);
    }
    if (!whole || preview !== s) dismiss();
    main.classList.add("carrying");
    if (whole) {
      destination(home);
      if (preview !== s) miniature(s, active === s);
      stop(s.tab);
      s.tab.classList.add("lift");
    } else {
      p.el.classList.add("lifted");
      destination(home);
      p.el.hidden = false;

      position(p.el, dimensions);
      stop(p.el);
      p.el.style.transform = "";
      p.el.classList.remove("landing");
      p.el.removeAttribute("data-moving");
    }
    // Only the size has inertia. Keep the grabbed point attached to the pointer.
    let pointerX = 0,
      pointerY = 0;
    const scale = Math.min(1, 244 / dimensions.w, 158 / dimensions.h);
    const small = { x: 0, y: 0, w: dimensions.w * scale, h: dimensions.h * scale };
    let held = { x: 0, y: 0, w: grip.width, h: grip.height };
    function track(b: Box) {
      held = b;
      const left = Math.max(0, Math.min(stage.width - b.w, pointerX - b.w * fraction));
      const top = Math.max(0, Math.min(stage.height - b.h, pointerY - gripY * b.h));
      p.el.style.transform = `translate(${left}px,${top}px) scale(${b.w / dimensions.w},${b.h / dimensions.h})`;
    }
    const card_limit = whole ? innerHeight - card.offsetTop - card.offsetHeight - gap : 0;
    function compact(x: number, y: number) {
      pointerX = x;
      pointerY = y;
      spring(p.el, held, small, track);
    }
    function highlightTab(next?: Workspace) {
      if (next === waiting) return;
      clearTimeout(timer);
      waiting?.tab.classList.remove("waiting");
      waiting = next;
      if (next) {
        next.tab.classList.add("waiting");
        timer = window.setTimeout(() => {
          next.tab.classList.remove("waiting");
          destination(next);
        }, 425);
      }
    }
    function dock(next: Workspace, tree: Tree) {
      if (whole) remove_workspace(s);
      else extract(s, id);
      next.root = tree;
      next.zoom = false;
      select(next, id);
    }
    function stripDrop(ev: PointerEvent) {
      if (lastZone !== "strip") resetZone();
      lastZone = "strip";
      const over = spaces.find(
        (_, i) => ev.clientX >= slots[i]!.left + 8 && ev.clientX <= slots[i]!.right - 8,
      );
      highlightTab(over);
      if (over) {
        hole.remove();
        if (over !== s)
          commit = () => {
            const i = over.focus;
            const boxes = tiles(over.root, bounds());
            const axis = axisFor(boxes.get(i)!);
            if (axis) dock(over, insert(over.root, i, id, axis));
          };
        return;
      }
      const slot = slots.filter((b) => ev.clientX > b.left + b.width / 2).length;
      const left = slots[slot]?.left ?? slots.at(-1)!.right;
      add.classList.add("accept");
      hole.className = "drop insertion";
      position(hole, { x: left - stage.left - 2, y: r.y - stage.top, w: 4, h: r.height });
      if (!hole.isConnected) main.append(hole);
      commit = () => {
        extract(s, id);
        const next = workspace(id, undefined, slot);
        select(next);
      };
    }
    function move(ev: PointerEvent) {
      const x = ev.clientX - stage.left,
        y = ev.clientY - stage.top;
      const dx = ev.clientX - e.clientX,
        dy = ev.clientY - e.clientY;
      const strip = y < 0;
      commit = undefined;
      add.classList.remove("accept");
      if (whole) {
        const travel = `${dx + heldX}px ${strip ? 0 : dy}px`;
        // Keep the live thumbnail on screen even at the outside docking targets.
        const left = Math.max(gap, Math.min(r.left + heldX + dx, innerWidth - r.width - gap));
        main.style.setProperty(
          "--travel",
          `${left - r.left - heldX}px ${strip ? 0 : Math.min(dy, card_limit)}px`,
        );
        s.tab.style.translate = travel;
        card.classList.toggle("detached", !strip);
        if (strip) {
          while (at + 1 < slots.length && r.left + heldX + dx > thresholds[at]! + 4) at++;
          while (at > 0 && r.left + heldX + dx < thresholds[at - 1]! - 4) at--;
        } else at = from;
        for (const [i, t] of spaces.entries()) {
          if (t === s) continue;
          const offset =
            i > from && i <= at ? -(r.width + 4) : i < from && i >= at ? r.width + 4 : 0;
          const left = slots[i]!.left;
          slide(t.tab, left, left + offset);
        }
        if (strip) {
          resetZone();
          return;
        }
      } else {
        if (strip) {
          compact(x, y);
          stripDrop(ev);
          return;
        }
        highlightTab();
        // Crossing a top caption on the way to the strip isn't a split.
        if (!lastZone && dy < 0 && e.clientY - stage.top < 32) {
          compact(x, y);
          return;
        }
      }
      if (
        !target ||
        !base ||
        folded(base.root, bounds()) ||
        x < -gap ||
        x > stage.width + gap ||
        y > stage.height + gap
      ) {
        resetZone();
        if (!whole) compact(x, y);
        return;
      }
      const dest = target;
      const split = splitAt(
        base.root,
        bounds(),
        Math.max(0, Math.min(stage.width, x)),
        Math.min(stage.height, y),
        lastZone,
        incoming,
      );
      if (!whole) compact(x, y);
      if (!split) {
        resetZone();
        return;
      }
      const { node, axis, first, key, box } = split;
      if (key !== lastZone) {
        resetZone(true);
        lastZone = key;
        const tree = insert(base.root, node, incoming, axis, first);
        const boxes = tiles(tree, bounds());
        let slot_index = 0;
        for (const member of leaves(incoming)) {
          const slot = slots_preview[slot_index++]!;
          const to = boxes.get(member)!;
          const d = axis === "x" ? "w" : "h";
          const start = slot.isConnected
            ? screen(slot)
            : { ...to, [axis]: box[axis] + (first ? 0 : box[d]), [d]: 0 };
          if (!slot.isConnected) main.append(slot);
          spring(slot, start, to, (b) => position(slot, b));
        }
        // Clip the live documents until release so terminals don't reflow under the pointer.
        for (const member of leaves(node)) {
          const item = pane(member);
          displaced.push(item);
          const el = item.el,
            original = item.box;
          spring(el, screen(el), boxes.get(member)!, (b) => {
            item.clipped = { ...b };
            position(el, { ...original, x: b.x, y: b.y });
            el.style.clipPath = `inset(0 ${Math.max(0, original.w - b.w)}px ${Math.max(0, original.h - b.h)}px 0 round var(--pane-radius))`;
          });
        }
        dock_tree = tree;
      }
      commit = () => dock(dest, dock_tree!);
    }
    function end(ok: boolean) {
      clearTimeout(timer);
      const previous = new Map(spaces.map((t) => [t, t.tab.getBoundingClientRect().left]));
      if (whole && at === from) previous.delete(s);
      const picked = screen(p.el);
      highlightTab();
      resetZone();
      add.classList.remove("accept");

      for (const t of spaces) {
        t.tab.style.translate = "";
        t.tab.classList.remove("lift", "destination");
      }
      nav.scrollLeft = initialScroll;
      main.classList.remove("carrying");
      dismiss(whole && (s === active || (ok && !!commit)));
      main.style.removeProperty("--travel");
      if (!whole) {
        stop(p.el);
        p.el.classList.remove("lifted");
        p.el.classList.add("landing");
        p.el.style.transform = "";
        p.el.style.translate = "";
        position(p.el, picked);
        p.el.hidden = false;
      }
      if (ok && commit) commit();
      else {
        if (ok && whole && at !== from) {
          spaces.splice(from, 1);
          spaces.splice(at, 0, s);
          nav.insertBefore(s.tab, spaces[at + 1]?.tab ?? null);
        }
        layout();
        if (active) pane(active.focus).view.frame.focus();
      }
      for (const t of spaces) {
        const left = t.tab.getBoundingClientRect().left;
        slide(t.tab, left, left, previous.get(t));
      }
    }
    return { move, end };
  });
}
// Prefer a neighbour sharing the longest edge, using settled layout coordinates.
function neighbour(s: Workspace, id: number, key: string) {
  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const forward = key === "ArrowRight" || key === "ArrowDown";
  const axis = horizontal ? "x" : "y",
    size = horizontal ? "w" : "h";
  const cross = horizontal ? "y" : "x",
    length = horizontal ? "h" : "w";
  const a = pane(id).box;
  let best: Pane | undefined,
    longest = 0;
  for (const i of ids(s)) {
    const b = pane(i).box;
    const [left, right] = forward ? [a, b] : [b, a];
    if (left[axis] + left[size] + gap !== right[axis]) continue;
    const overlap =
      Math.min(a[cross] + a[length], b[cross] + b[length]) - Math.max(a[cross], b[cross]);
    if (overlap > longest) {
      best = pane(i);
      longest = overlap;
    }
  }
  return best;
}
// Trade places with the neighbour on that side. With none, run the length of
// that edge, as a drop there would.
function move_pane(s: Workspace, id: number, key: string) {
  if (single(s) || typeof s.root === "number") return;
  const axis = key === "ArrowLeft" || key === "ArrowRight" ? "x" : "y";
  const first = key === "ArrowLeft" || key === "ArrowUp";
  const beside = neighbour(s, id, key);
  const other = beside && ids(s).find((i) => pane(i) === beside);
  if (other) s.root = swap(s.root, id, other);
  else {
    const rest = remove(s.root, id)!;
    const across = axis === "x" ? "h" : "w";
    // It already has the whole edge.
    if (pane(id).box[across] === bounds()[across]) return;
    const root = insert(rest, rest, id, axis, first);
    if (folded(root, bounds())) return;
    s.root = root;
  }
  select(s, id, false);
}
// Join the next workspace beside its focused pane, or start one past the end.
function send_pane(s: Workspace, id: number, step: number) {
  const index = spaces.indexOf(s) + step;
  const next = spaces[index];
  if (next) {
    const box = tiles(next.root, bounds()).get(next.focus)!;
    const axis = !folded(next.root, bounds()) && axisFor(box);
    if (!axis) return;
    extract(s, id);
    next.root = insert(next.root, next.focus, id, axis);
    next.zoom = false;
    select(next, id, false);
  } else if (typeof s.root === "object") {
    extract(s, id);
    select(workspace(id, undefined, Math.max(index, 0)), id, false);
  }
}
// The browser decides whether focus deserves a ring from the last input to
// this document. A chord arrives from a frame, so ask for the ring outright.
function focus_title(id: number) {
  const { caption } = pane(id);
  caption.classList.add("ringed");
  caption.focus();
}
function handles(id: number) {
  const p = pane(id);
  p.caption.tabIndex = 0;
  p.caption.setAttribute("role", "group");
  p.caption.setAttribute(
    "aria-keyshortcuts",
    "Enter Escape Space Delete ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown " +
      "Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+PageUp Shift+PageDown",
  );
  p.caption.setAttribute("aria-labelledby", "title-" + id);
  p.caption.onfocus = () => {
    const s = owner(id);
    if (s && s === active && s.focus !== id && !cancelDrag) select(s, id, false);
  };
  p.caption.onblur = () => p.caption.classList.remove("ringed");
  p.caption.onkeydown = (event) => {
    if (event.key === ":" && event.target === p.caption && !cancelDrag) {
      event.preventDefault();
      host.showCommands(p.caption);
      return;
    }
    if (event.target !== p.caption || event.ctrlKey || event.metaKey || event.altKey || cancelDrag)
      return;
    const s = owner(id)!;
    if (event.shiftKey) {
      if (event.key.startsWith("Arrow")) move_pane(s, id, event.key);
      else if (event.key === "PageUp" || event.key === "PageDown")
        send_pane(s, id, event.key === "PageUp" ? -1 : 1);
      else return;
      focus_title(id);
    } else if (event.key === "Enter" || event.key === "Escape") {
      if (!event.repeat) focusView(p.view);
    } else if (event.key === " ") {
      if (!event.repeat && !p.zoom.hidden) {
        toggle_zoom(s, id, false);
      }
    } else if (event.key === "Delete") {
      if (!event.repeat) close_pane(id);
    } else if (event.key === "PageUp" || event.key === "PageDown") {
      const step = event.key === "PageUp" ? -1 : 1;
      const next = spaces[(spaces.indexOf(s) + step + spaces.length) % spaces.length]!;
      select(next, next.focus, false);
      focus_title(next.focus);
    } else if (event.key.startsWith("Arrow")) {
      const next = !single(s) && neighbour(s, id, event.key);
      if (next) focus_title(ids(s).find((i) => pane(i) === next)!);
    } else return;
    event.preventDefault();
  };
  p.caption.onpointerdown = (e) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const s = owner(id)!;
    if (!s.zoom && !folded(s.root, bounds())) carry(e, s, id);
  };
  p.caption.onclick = (e) => {
    if (!(e.target as Element).closest("button")) select(owner(id)!, id);
  };
  p.caption.ondblclick = (e) => {
    if ((e.target as Element).closest("button")) return;
    if (!p.zoom.hidden) p.zoom.click();
  };
  middle(p.caption, () => close_pane(id));
}
// Browsers keep a few chords, such as Ctrl+Shift+W, for their own tabs. They
// only reach the page in an installed window, so only offer them there.
const app_window = matchMedia("(display-mode: standalone), (display-mode: fullscreen)");
function step_pane(step: number) {
  const all = ids(active!);
  select(active!, all[(all.indexOf(active!.focus) + step + all.length) % all.length]!);
}
function step_workspace(step: number) {
  select(spaces[(spaces.indexOf(active!) + step + spaces.length) % spaces.length]!);
}
async function split_terminal() {
  const from = active?.focus;
  const display = await serve(host, (view) => {
    display.close();
    open(view, from);
  });
  await start_shell(display.address, from ? pane(from)?.directory : undefined);
}
function open(view: LowlandView, from?: number, welcome = false) {
  cancelDrag?.();
  dismiss();
  const id = ++serial;
  const url = new URL(view.url);
  const glyph = "document";
  const title = url.pathname.split("/").filter(Boolean).pop() || url.host;
  const el = document.createElement("article"),
    caption = document.createElement("div");
  caption.className = "caption";
  const text = span(title);
  text.id = "title-" + id;
  const zoom = button(
    "Maximise pane",
    () => {
      toggle_zoom(owner(id)!, id);
    },
    "maximise",
  );

  caption.append(
    icon(glyph),
    text,
    zoom,
    button("Close pane", () => close_pane(id), "close"),
  );
  const p: Pane = { view, el, caption, zoom, title, glyph, box: bounds(), from };
  panes.set(id, p);
  handles(id);
  const actions = [
    {
      get label() {
        return zoom.ariaLabel!;
      },
      get menuLabel() {
        return owner(id)?.zoom ? "Restore" : "Maximise";
      },
      enabled: () => !zoom.hidden,
      run: () => zoom.click(),
    },
    {
      label: "Move to new workspace",
      enabled: () => typeof owner(id)?.root === "object",
      run: () => detach(id),
    },
    {
      label: "Close pane",
      menuLabel: "Close",
      shortcut: app_window.matches ? "Ctrl+Shift+W" : undefined,
      keys: ["Ctrl+Shift+W"],
      run: () => close_pane(id),
    },
  ];
  for (const action of actions) command(el, action);
  contextMenu(caption, () => actions);
  const forget = command(document, {
    get label() {
      return "Focus " + p.title;
    },
    enabled: () => active?.focus !== id,
    run() {
      select(owner(id)!, id, false);
      focusView(view);
    },
  });
  function focus() {
    const s = owner(id);
    if (!cancelDrag && s && s === active && !el.hidden && s.focus !== id) select(s, id, false);
  }
  view.frame.addEventListener("focus", focus);
  view.closed.then(() => {
    const s = owner(id);
    if (!s) return;
    cancelDrag?.();
    dismiss();
    // Its close button may be the one with focus, on the pane or on the tab.
    const last = typeof s.root === "number";
    const leaving = [el, last && s.tab].some((it) => it && it.contains(document.activeElement));
    const restore = leaving || (active === s && s.focus === id);
    closeMenu();
    extract(s, id);
    forget();
    panes.delete(id);
    el.remove();
    if (active) select(active, active.focus, restore);
    else if (parent !== top) host.close();
    else {
      focusControl(add);
      host.showCommands(add);
    }
  });
  connectView(
    view,
    host,
    (message) => {
      if (!panes.has(id)) return;
      if (message.type === "focus") focus();
      if (message.type === "owns-views") p.owns_views = true;
      if (message.type === "reveal") select(owner(id)!, id);
      if (message.type === "title" && typeof message.title === "string" && message.title.trim()) {
        p.title = text.textContent = message.title.slice(0, 80);
        if (view.frame.title === view.url) view.frame.title = p.title;
        if (message.icon && message.icon !== p.glyph) {
          p.glyph = message.icon;
          caption.firstChild!.replaceWith(icon(p.glyph));
        }
        // Files and Terminal report their folder. Other paths are relative.
        const resource = message.resource;
        p.directory =
          typeof resource === "string" && /^\/[^\n]*$/.test(resource) ? resource : undefined;
        p.identity = p.title.replace(/\s*•$/, "");
        describe();
      }
    },
    (child) => open(child, id),
  );
  // Put the frame immediately after its content in sequential focus order.
  el.append(view, caption);
  // The welcome document shares the terminal's workspace even when the
  // display is too narrow for both. Keep typing directed at the shell.
  const target = welcome && from && owner(from);
  if (target && from) {
    target.root = insert(target.root, from, id, "x");
    describe();
    layout();
  } else place(id, from);
  main.append(el);
  if (!target && !choosing()) view.frame.focus();
  return id;
}
// Firefox can stop at the containing document on the way out of an iframe.
// Let native Tab finish first, then complete the transition if it stopped there.
document.addEventListener("focus", () => {
  const frame = document.activeElement;
  if (!(frame instanceof HTMLIFrameElement)) return;
  setTimeout(() => {
    if (document.activeElement === frame && document.hasFocus())
      frame.closest("article")?.querySelector<HTMLElement>(".caption")?.focus();
  }, 0);
});
main.tabIndex = -1;
const display = await serve(host, (view) => open(view));
// A new shell starts beside the focused pane's work.
const shell = () => start_shell(display.address, active && pane(active.focus).directory);
const add = document.querySelector<HTMLButtonElement>("#add")!;
add.onclick = shell;
for (const action of [
  {
    label: "New terminal here",
    shortcut: "Ctrl+Shift+Enter",
    keys: ["Ctrl+Shift+Enter"],
    enabled: () => !!active,
    run: () => void split_terminal(),
  },
  {
    // With nothing open there is no "here", so both chords land on this one.
    get label() {
      return active ? "New terminal workspace" : "New terminal";
    },
    shortcut: app_window.matches ? "Ctrl+Shift+T" : undefined,
    keys: ["Ctrl+Shift+T", "Ctrl+Shift+Enter"],
    run: () => void shell(),
  },
  {
    label: "Focus pane title",
    shortcut: "Ctrl+Shift+.",
    keys: ["Ctrl+Shift+Period"],
    enabled: () => !!active,
    run: () => focus_title(active!.focus),
  },
  {
    label: "Previous pane",
    shortcut: "Ctrl+Shift+[",
    keys: ["Ctrl+Shift+BracketLeft"],
    enabled: () => typeof active?.root === "object",
    run: () => step_pane(-1),
  },
  {
    label: "Next pane",
    shortcut: "Ctrl+Shift+]",
    keys: ["Ctrl+Shift+BracketRight"],
    enabled: () => typeof active?.root === "object",
    run: () => step_pane(1),
  },
  {
    label: "Previous workspace",
    shortcut: "Ctrl+Shift+PageUp",
    keys: ["Ctrl+Shift+PageUp", "Ctrl+Shift+Tab"],
    enabled: () => spaces.length > 1,
    run: () => step_workspace(-1),
  },
  {
    label: "Next workspace",
    shortcut: "Ctrl+Shift+PageDown",
    keys: ["Ctrl+Shift+PageDown", "Ctrl+Tab"],
    enabled: () => spaces.length > 1,
    run: () => step_workspace(1),
  },
  ...workspace_actions(() => active),
])
  command(document, action);
const launcher = document.querySelector<HTMLButtonElement>("#commands")!;
launcher.title =
  "Commands (" +
  (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘⇧P" : "Ctrl+Shift+P") +
  " or Ctrl+Shift+Space)";
launcher.onmousedown = (e) => e.preventDefault();
// The button belongs to the workspace, so read its path from the outside in.
launcher.onclick = () => host.showCommands(active && pane(active.focus).view.frame, "outside");
function resized() {
  cancelDrag?.();
  dismiss();
  closeMenu();
  layout(active, undefined, true);
}
// Resizing a pane from an observer is too late for observers in its app, which
// then report an error and wait a frame. The window's own event comes first.
addEventListener("resize", resized);
new ResizeObserver(resized).observe(main);
const welcome = new URL(location.href).searchParams.get("welcome");
if (welcome) {
  // Separate, one-shot destinations avoid guessing which program won a race.
  const first = await serve(host, async (view) => {
    first.close();
    const id = open(view);
    const docs = await serve(host, (document) => {
      docs.close();
      open(document, id, welcome === "land.low.Preview");
    });
    await start(welcome, docs.address);
  });
  await start_shell(first.address);
} else await shell();
