// SPDX-License-Identifier: MIT
export interface Command {
  label: string;
  shortcut?: string;
  enabled?: () => boolean;
  run: () => void;
}

export type Entry = Pick<Command, "label" | "shortcut"> & { source: string; icon?: string };
export type Presenter = (items: Entry[]) => Promise<number | null | undefined>;

// The DOM is the registry. Dispatch from the focus leaf before opening any UI.
export function command(target: Node, action: Command) {
  let live = true;
  function collect(event: Event) {
    const available = () => live && target.isConnected && (action.enabled?.() ?? true);
    if (!available()) return;
    (event as CustomEvent<Command[]>).detail.push({
      label: action.label,
      shortcut: action.shortcut,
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
export const command_hosts = new WeakMap<object, (target: Element, child?: Offer) => void>();

async function collect(target: Element, child_offer?: Offer): Promise<Offer> {
  const actions: Command[] = [];
  target.dispatchEvent(
    new CustomEvent("lowland-commands", {
      bubbles: true,
      composed: true,
      detail: actions,
    }),
  );
  const items = actions.map(({ label, shortcut }) => ({ label, shortcut, source: document.title }));
  const child = command_frames.get(target);
  const remote = child_offer ?? (child && (await request(child)));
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
) {
  const show = command_hosts.get(host);
  if (!show || !frame.isConnected) return port.close();
  show(frame, {
    items,
    choose(index) {
      port.postMessage(index);
      port.close();
    },
  });
}

export function commands(port: MessagePort, forward: boolean, present?: Presenter) {
  let showing = false;
  async function show(target = focused(), child?: Offer) {
    if (showing) return child?.choose(null);
    showing = true;
    try {
      // Carry the actual focus path upwards. activeElement can still point at
      // the previous iframe immediately after switching between siblings.
      const offer = await collect(target, child);
      if (forward) {
        const { port1, port2 } = new MessageChannel();
        reply(port1, offer);
        port.postMessage({ type: "show-commands", items: offer.items, port: port2 }, [port2]);
      } else if (present) {
        offer.choose(await present(offer.items));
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
