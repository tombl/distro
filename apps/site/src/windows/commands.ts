// SPDX-License-Identifier: MIT
export interface Command {
  label: string;
  /** A hint for a key the app already handles. */
  shortcut?: string;
  /** Chords that run this from anywhere inside the target, including nested
   * documents. Reserved for embedders. See "Who owns a key" in hig.md. */
  keys?: string[];
  enabled?: () => boolean;
  run: () => void;
}

export type Entry = Pick<Command, "label" | "shortcut"> & {
  source: string;
  icon?: string;
  /** Steps from the focused element. Everything on one element shares a step. */
  scope: number;
};
/** Read the path from the focused element, or from the outermost document. */
export type From = "inside" | "outside";
export type Presenter = (items: Entry[], from: From) => Promise<Entry | null | undefined>;

// Chords claimed by this document and by the documents that embed it.
const claimed = new Set<string>();
export const claimed_keys = () => [...claimed];

// Letters follow the layout. Brackets and punctuation go by position, since
// Shift changes their character.
export function chord(event: KeyboardEvent) {
  const key = /^[a-z]$/i.test(event.key) ? event.key.toUpperCase() : event.code.replace("Key", "");
  return (
    (event.ctrlKey ? "Ctrl+" : "") +
    (event.altKey ? "Alt+" : "") +
    (event.metaKey ? "Meta+" : "") +
    (event.shiftKey ? "Shift+" : "") +
    key
  );
}

type Found = Command & { target: EventTarget };
function gather(target: Element) {
  const actions: Found[] = [];
  target.dispatchEvent(
    new CustomEvent("lowland-commands", { bubbles: true, composed: true, detail: actions }),
  );
  return actions;
}

// The DOM is the registry. Dispatch from the focus leaf before opening any UI.
export function command(target: Node, action: Command) {
  let live = true;
  for (const key of action.keys ?? []) claimed.add(key);
  function collect(event: Event) {
    const available = () => live && target.isConnected && (action.enabled?.() ?? true);
    if (!available()) return;
    (event as CustomEvent<Found[]>).detail.push({
      target: event.currentTarget!,
      label: action.label,
      shortcut: action.shortcut,
      keys: action.keys,
      run: () => {
        if (available()) action.run();
      },
    });
  }
  target.addEventListener("lowland-commands", collect);
  return () => {
    live = false;
    target.removeEventListener("lowland-commands", collect);
  };
}

function focused() {
  let node = document.activeElement ?? document.body;
  while (node.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
  return node;
}

export function paletteKey(event: KeyboardEvent) {
  return (
    !event.isComposing &&
    !event.altKey &&
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    (event.key.toLowerCase() === "p" || (event.ctrlKey && event.key === " "))
  );
}

interface Offer {
  items: Entry[];
  choose: (index?: number | null) => void;
}

// Only frames that completed the optional command handshake are queried.
export const command_frames = new WeakMap<Element, MessagePort>();
export const command_hosts = new WeakMap<
  object,
  (target: Element, child?: Offer, from?: From) => void
>();

async function collect(target: Element, child_offer?: Offer): Promise<Offer> {
  const actions = gather(target);
  const child = command_frames.get(target);
  const remote = child_offer ?? (child && (await request(child)));
  // Continue counting from the embedded document's outermost element.
  let scope = remote?.items.at(-1)?.scope ?? 0;
  let previous: EventTarget | undefined;
  const items = actions.map(({ label, shortcut, target }) => {
    if (target !== previous) scope++;
    previous = target;
    return { label, shortcut, source: document.title, scope };
  });
  const count = remote?.items.length ?? 0;
  return {
    items: remote ? remote.items.concat(items) : items,
    choose(index) {
      // Cancel returns focus to the leaf. A parent action takes focus itself.
      const local = index != null && index >= count;
      // A leaf with only document focus can't restore it by focusing <body>.
      if (remote && index !== null && !local && target instanceof HTMLIFrameElement)
        target.focus({ preventScroll: true });
      remote?.choose(local ? null : index);
      if (index === null || (remote && !local)) return;
      if (
        target instanceof HTMLElement &&
        target.isConnected &&
        (!remote || !(target instanceof HTMLIFrameElement))
      )
        target.focus({ preventScroll: true });
      if (local) actions[index - count]?.run();
    },
  };
}

// One private reply port per snapshot. A choice is meaningful only on this port.
function request(child: MessagePort): Promise<Offer | undefined> {
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    function choose(index?: number | null) {
      port1.postMessage(index);
      port1.close();
    }
    // Navigation or a stalled document must not strand its parent's commands.
    const timeout = setTimeout(() => {
      choose(null);
      resolve(undefined);
    }, 500);
    port1.onmessage = ({ data }) => {
      clearTimeout(timeout);
      resolve({ items: data, choose });
    };
    child.postMessage({ type: "collect", port: port2 }, [port2]);
  });
}

function reply(port: MessagePort, offer: Offer) {
  port.onmessage = ({ data }) => {
    port.close();
    offer.choose(data);
  };
}

export async function respond(port: MessagePort) {
  const offer = await collect(focused());
  reply(port, offer);
  port.postMessage(offer.items);
}

export function receiveCommands(
  host: object,
  frame: HTMLIFrameElement,
  items: Entry[],
  port: MessagePort,
  from: From,
) {
  const show = command_hosts.get(host);
  if (!show || !frame.isConnected) return port.close();
  show(
    frame,
    {
      items,
      choose(index) {
        port.postMessage(index);
        port.close();
      },
    },
    from,
  );
}

// Run the innermost command for a chord. A nested document has already looked.
export function runKey(host: object, target: Element, key: string) {
  const action = gather(target).find((action) => action.keys?.includes(key));
  if (action) action.run();
  else key_parents.get(host)?.(key);
}
const key_parents = new WeakMap<object, (key: string) => void>();

// The embedder's short list wins over the focused app, so a chord always means
// the same thing. Every other key belongs to the app.
export function forwardKeys(host: object, port: MessagePort, parent_keys: string[]) {
  const outer = new Set(parent_keys);
  for (const key of outer) claimed.add(key);
  key_parents.set(host, (key) => {
    if (outer.has(key)) port.postMessage({ type: "key", key });
  });
}
export function listenKeys(host: object) {
  addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing) return;
      const key = chord(event);
      if (!claimed.has(key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat || /Page|Bracket|Tab/.test(key)) runKey(host, focused(), key);
    },
    true,
  );
}

export function commands(port: MessagePort, forward: boolean, present?: Presenter) {
  let showing = false;
  async function show(target = focused(), child?: Offer, from: From = "inside") {
    if (showing) return child?.choose(null);
    showing = true;
    try {
      // Carry the actual focus path upwards. activeElement can still point at
      // the previous iframe immediately after switching between siblings.
      const offer = await collect(target, child);
      if (forward) {
        const { port1, port2 } = new MessageChannel();
        reply(port1, offer);
        port.postMessage({ type: "show-commands", items: offer.items, from, port: port2 }, [port2]);
      } else if (present) {
        const choice = await present(offer.items, from);
        offer.choose(choice && offer.items.indexOf(choice));
      }
    } finally {
      showing = false;
    }
  }
  if (!forward && !present) return show;
  addEventListener(
    "keydown",
    (event) => {
      if (!paletteKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) void show();
    },
    true,
  );
  return show;
}
