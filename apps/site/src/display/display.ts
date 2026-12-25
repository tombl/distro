// SPDX-License-Identifier: MIT
/** Either the VM's display host or a delegate that transfers the port to it. */
export interface DisplayHost {
  listen(port: MessagePort): void;
}

export interface Listener {
  readonly address: string;
  /** Stop accepting views. Already accepted views stay alive. */
  close(): void;
}

export type DisplayMessage =
  | { address: string }
  | { url: string; src: string; connection: MessagePort }
  | { ended: true };

export class LowlandView extends HTMLElement {
  readonly url: string;
  #connection?: MessagePort;
  #done = Promise.withResolvers<void>();
  #disposed = false;
  #dispose = () => this.close();
  readonly closed = this.#done.promise;
  readonly frame = document.createElement("iframe");

  constructor(url = "about:blank", src = url, connection?: MessagePort) {
    super();
    this.url = url;
    this.frame.title = url;
    this.frame.src = src;
    this.#connection = connection;
    if (connection) {
      connection.onmessage = this.#dispose;
      addEventListener("pagehide", this.#dispose);
    }
  }

  connectedCallback() {
    if (!this.#disposed && !this.frame.parentNode) this.append(this.frame);
  }

  // DOM moves and callback return do not end a view.
  close() {
    if (this.#disposed) return;
    this.#disposed = true;
    removeEventListener("pagehide", this.#dispose);
    this.#connection?.postMessage(null);
    this.#connection?.close();
    this.frame.remove();
    this.remove();
    this.#done.resolve();
  }
}
customElements.define("lowland-view", LowlandView);

export async function serve(host: DisplayHost, handle: (view: LowlandView) => unknown) {
  if (typeof handle !== "function") throw new TypeError("A view handler is required");
  const { port1, port2 } = new MessageChannel();
  const ready = Promise.withResolvers<Listener>();
  let stopped = false;
  function close() {
    if (stopped) return;
    stopped = true;
    removeEventListener("pagehide", close);
    // Drain offers already in flight until the host confirms shutdown.
    port1.postMessage(null);
  }
  port1.onmessage = async ({ data }: MessageEvent<DisplayMessage>) => {
    if ("ended" in data) return port1.close();
    if ("address" in data) return ready.resolve({ address: data.address, close });
    const view = new LowlandView(data.url, data.src, data.connection);
    if (stopped) return view.close();
    try {
      await handle(view);
    } catch (error) {
      view.close();
      console.error(error);
    }
  };
  host.listen(port2);
  addEventListener("pagehide", close);
  return ready.promise;
}

declare global {
  interface HTMLElementTagNameMap {
    "lowland-view": LowlandView;
  }
}
