// SPDX-License-Identifier: MIT
import { serve, type DisplayHost, type LowlandView } from "../display/display.js";

import {
  claimed_keys,
  command_frames,
  command_hosts,
  commands,
  forwardKeys,
  listenKeys,
  receiveCommands,
  respond,
  runKey,
  type From,
  type Presenter,
} from "./commands.js";
export { command, paletteKey } from "./commands.js";

type Request =
  | { type: "title"; title: string; icon?: string; resource?: string }
  | { type: "focus"; uninvited?: boolean }
  // This view, or one inside it, is about to ask a question.
  | { type: "reveal" }
  // The views opened from this one end with it.
  | { type: "owns-views" };

const protocol = "lowland.window/1";

// A button posts only a destination to a guest handler. The handler owns
// the command, its arguments and its working directory.
export async function launch(endpoint: string, address: string) {
  const response = await fetch(endpoint, { method: "POST", body: address + "\n" });
  if (!response.ok || (await response.text()).trim() !== "started")
    throw new Error("Could not launch from " + endpoint);
}

// When a focused child disappears, Firefox can use the first focus call
// just to activate its parent document. Activate that document first.
export function focusControl(control: HTMLElement) {
  if (!document.hasFocus()) window.focus();
  control.focus();
}

// Focus moving straight into a nested view skips the documents around it.
type Parent = {
  port: MessagePort;
  on_close: (() => void) | null;
  asks: Map<LowlandView, () => void>;
};
const parents = new WeakMap<DisplayHost, Parent>();
function guard({ port, on_close, asks }: Parent) {
  port.postMessage({ type: "handle-close", enabled: !!on_close || asks.size > 0 });
}

// Chromium and WebKit keep the last frame this document focused as its active
// element, even after a click straight into a sibling. Go by what frames report.
let latest: HTMLIFrameElement | undefined;
export function focusedFrame() {
  const active = document.activeElement;
  if (!(active instanceof HTMLIFrameElement)) return;
  if (!latest) return active;
  // A removed frame leaves the keyboard with nobody.
  return latest.isConnected ? latest : undefined;
}

// A cross-origin frame can take focus without restoring its editing surface.
const view_ports = new WeakMap<LowlandView, MessagePort>();
export function focusView(view: LowlandView) {
  // Focusing the active element again does nothing.
  if (focusedFrame() !== view.frame && document.activeElement === view.frame) view.frame.blur();
  view.frame.focus();
  latest = view.frame;
  view_ports.get(view)?.postMessage({ type: "request-focus" });
}

// User-initiated closes may need a decision inside the app. Disconnects
// and explicit view.close() always finish immediately.
const close_handlers = new WeakMap<LowlandView, MessagePort>();
export function requestClose(view: LowlandView) {
  const port = close_handlers.get(view);
  if (!port) {
    view.close();
    return false;
  }
  port.postMessage({ type: "request-close" });
  return true;
}

/** Whether a close would ask first, as with unsaved work. */
export const guarded = (view: LowlandView) => close_handlers.has(view);

// Pointer capture keeps coordinates relative to the source. Its embedder
// can hit-test siblings without looking inside any of their documents.
export type Drag = {
  phase: "over" | "drop" | "leave";
  kind: string;
  label: string;
  x: number;
  y: number;
  reply?: MessagePort;
};
const drop_targets = new WeakMap<HTMLIFrameElement, MessagePort>();
function drag_router(frame: HTMLIFrameElement) {
  let previous: MessagePort | undefined;
  let badge: HTMLElement | undefined;
  const clear = () => {
    previous?.postMessage({ type: "drag", drag: { phase: "leave" } });
    previous = undefined;
    badge?.remove();
    badge = undefined;
  };
  function route(drag: Drag) {
    if (drag.phase === "leave") return clear();
    const rect = frame.getBoundingClientRect();
    const x = rect.left + drag.x,
      y = rect.top + drag.y;
    const target = document.elementFromPoint(x, y);
    const port = target instanceof HTMLIFrameElement ? drop_targets.get(target) : undefined;
    if (previous && port !== previous) clear();
    if (target && port) {
      const box = target.getBoundingClientRect();
      port.postMessage(
        { type: "drag", drag: { ...drag, x: x - box.left, y: y - box.top } },
        drag.reply ? [drag.reply] : [],
      );
      previous = port;
    }
    if (drag.phase === "drop") return clear();
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "drag-label";
      badge.textContent = drag.label;
      document.body.append(badge);
    }
    badge.style.transform = `translate(${x + 12}px,${y + 12}px)`;
  }
  return { route, clear };
}

// Session messages are optional. Ordinary HTTP documents need no client.
export function connectView(
  view: LowlandView,
  host: DisplayHost,
  receive: (message: Request) => void,
  children?: (child: LowlandView) => void,
) {
  const frame = view.frame;
  const drag = drag_router(frame);
  const origin = new URL(frame.src).origin;
  let current: MessagePort | undefined;
  let listener: ReturnType<typeof serve> | undefined;
  // Closing this document would close the view too, so it has to ask as well.
  function guard_view(port?: MessagePort) {
    if (port) close_handlers.set(view, port);
    else if (!close_handlers.delete(view)) return;
    const parent = parents.get(host);
    if (!parent) return;
    if (!port) parent.asks.delete(view);
    else
      parent.asks.set(view, () => {
        receive({ type: "reveal" });
        requestClose(view);
      });
    guard(parent);
  }
  async function destination() {
    if (!children) return;
    listener ??= serve(host, children);
    return (await listener).address;
  }
  function connect() {
    drag.clear();
    drop_targets.delete(frame);
    command_frames.delete(frame);
    guard_view();
    current?.close();
    const { port1, port2 } = new MessageChannel();
    current = port1;
    view_ports.set(view, port1);
    port1.onmessage = async ({ data }) => {
      if (current !== port1 || typeof data?.type !== "string") return;
      if (data.type === "drop-ready") drop_targets.set(frame, port1);
      else if (data.type === "drag") drag.route(data.drag);
      else if (data.port instanceof MessagePort) {
        if (data.type === "show-commands" && Array.isArray(data.items) && document.hasFocus()) {
          receive({ type: "focus" });
          receiveCommands(host, frame, data.items, data.port, data.from);
        }
        if (data.type === "display") host.listen(data.port);
        if (data.type === "destination") {
          if (data.owner) receive({ type: "owns-views" });
          data.port.postMessage(await destination());
          data.port.close();
        }
      } else if (data.type === "key") {
        // Only the frame with focus can speak for the keyboard.
        if (focusedFrame() === frame && claimed_keys().includes(data.key))
          runKey(host, frame, data.key);
      } else if (data.type === "commands-ready") {
        command_frames.set(frame, port1);
      } else if (data.type === "handle-close") {
        guard_view(data.enabled ? port1 : undefined);
      } else if (data.type === "close") view.close();
      else if (data.type === "focus") {
        const detail = data.uninvited === true;
        if (document.hasFocus()) latest = frame;
        frame.dispatchEvent(new CustomEvent("viewfocus", { bubbles: true, detail }));
        parents.get(host)?.port.postMessage({ type: "focus", uninvited: detail });
        receive(data);
      } else if (data.type === "title") receive(data);
    };
    frame.contentWindow?.postMessage(
      { protocol, commands: command_hosts.has(host), keys: claimed_keys() },
      origin,
      [port2],
    );
  }
  frame.referrerPolicy = "origin";
  frame.addEventListener("load", connect);
  view.closed.then(() => {
    frame.removeEventListener("load", connect);
    drag.clear();
    drop_targets.delete(frame);
    command_frames.delete(frame);
    guard_view();
    current?.close();
    view_ports.delete(view);
    current = undefined;
    void listener?.then((display) => display.close());
  });
}

export interface Session extends DisplayHost {
  showCommands(target?: Element, from?: From): void;
  /** The address for views beside this one. An owner takes them along when it closes. */
  destination(owner?: boolean): Promise<string | undefined>;
  title(title: string, icon?: string, resource?: string): void;
  drag(event: Drag): void;
  onDrag(handler: (event: Drag) => void): void;
  onFocus(handler: () => void): void;
  onClose(handler: (() => void) | null): void;
  close(): void;
}

export function session(present?: Presenter) {
  const parentOrigin = new URL(document.referrer).origin;
  return new Promise<Session>((resolve) => {
    function connect({ data, ports, origin, source }: MessageEvent) {
      if (
        source !== parent ||
        origin !== parentOrigin ||
        data?.protocol !== protocol ||
        ports.length !== 1
      )
        return;
      removeEventListener("message", connect);
      const port = ports[0]!;
      // Switching directly between iframe contents can skip focus on the frame element.
      // An app nobody has touched took focus by itself, or was given it. When it
      // takes it, Firefox tells only the document, which a window hears first.
      addEventListener(
        "focus",
        ({ target }) => {
          if (target instanceof Element) return;
          port.postMessage({ type: "focus", uninvited: !navigator.userActivation.hasBeenActive });
        },
        true,
      );
      // Firefox may spend the first click after leaving the parent menu
      // activating the document. Let the native press still place the caret.
      addEventListener(
        "pointerdown",
        (event) => {
          if (
            !document.hasFocus() &&
            event.target instanceof Element &&
            event.target.matches("input, textarea")
          )
            window.focus();
        },
        true,
      );
      const showCommands = commands(port, data.commands === true, present);
      const self: Parent = { port, on_close: null, asks: new Map() };
      let on_drag: ((event: Drag) => void) | undefined;
      let enter: (() => void) | undefined;
      // WebKit refuses to focus a control in an app nobody has used yet, so
      // the first key arrives on the body. Focus the control and hand it that
      // key, while preserving ordinary Tab navigation.
      addEventListener(
        "keydown",
        (event) => {
          if (event.target !== document.body || event.key === "Tab" || !enter) return;
          enter();
          const control = document.activeElement;
          if (!control || control === document.body) return;
          event.stopImmediatePropagation();
          if (!control.dispatchEvent(new KeyboardEvent("keydown", event))) event.preventDefault();
        },
        true,
      );
      port.onmessage = ({ data }) => {
        if (data?.type === "drag") on_drag?.(data.drag);
        if (data?.type === "collect" && data.port instanceof MessagePort) void respond(data.port);
        if (data?.type === "request-close") {
          if (self.on_close) self.on_close();
          else for (const ask of self.asks.values()) ask();
        }
        if (data?.type === "request-focus" && enter) {
          // Firefox can activate the document after accepting the focus request.
          if (!document.hasFocus()) document.addEventListener("focus", enter, { once: true });
          enter();
        }
      };
      const app: Session = {
        showCommands: (target, from) => showCommands(target, undefined, from),
        destination: (owner = false) =>
          new Promise((reply) => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = ({ data }) => {
              port1.close();
              reply(data);
            };
            port.postMessage({ type: "destination", owner, port: port2 }, [port2]);
          }),
        listen: (channel) => port.postMessage({ type: "display", port: channel }, [channel]),
        title: (title, icon, resource) =>
          port.postMessage({ type: "title", title, icon, resource }),
        drag(drag) {
          port.postMessage({ type: "drag", drag }, drag.reply ? [drag.reply] : []);
        },
        onDrag(handler) {
          on_drag = handler;
          port.postMessage({ type: "drop-ready" });
        },
        onFocus(handler) {
          enter = handler;
        },
        onClose(handler) {
          self.on_close = handler;
          guard(self);
        },
        close: () => port.postMessage({ type: "close" }),
      };
      parents.set(app, self);
      if (Array.isArray(data.keys)) forwardKeys(app, port, data.keys);
      listenKeys(app);
      if (data.commands || present) command_hosts.set(app, showCommands);
      if (data.commands) port.postMessage({ type: "commands-ready" });
      resolve(app);
    }
    addEventListener("message", connect);
  });
}
