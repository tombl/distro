// @ts-check
// Classic script, installed before guest scripts can capture the constructor.
(() => {
  const Native = window.WebSocket;
  const worker = navigator.serviceWorker;
  if (!worker?.controller || Symbol.for("lowland.websocket") in Native) return;
  const encoder = new TextEncoder();
  const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
  const origin = location.origin.replace(/^http/, "ws");

  class GuestSocket extends EventTarget {
    #state = 0;
    #protocol = "";
    #binary = "blob";
    #buffered = 0;
    #channel = new MessageChannel();
    #timer = 0;
    #finished = new AbortController();
    #url = "";

    /** @param {URL} url @param {string[]} protocols */
    constructor(url, protocols) {
      super();
      this.#url = url.href;
      const { port1, port2 } = this.#channel;
      port1.onmessage = ({ data }) => {
        switch (data.type) {
          case "open":
            if (this.#state !== 0) return;
            clearTimeout(this.#timer);
            this.#state = 1;
            this.#protocol = data.protocol;
            navigator.locks
              .request(data.lock, { mode: "shared", signal: this.#finished.signal }, () =>
                this.#finish(),
              )
              .catch(() => {});
            this.dispatchEvent(new Event("open"));
            break;
          case "message": {
            if (this.#state !== 1) return;
            const value = data.data;
            const message =
              typeof value === "string"
                ? value
                : this.#binary === "blob"
                  ? new Blob([value])
                  : value.byteLength === value.buffer.byteLength
                    ? value.buffer
                    : value.slice().buffer;
            this.dispatchEvent(new MessageEvent("message", { origin: url.origin, data: message }));
            break;
          }
          case "sent":
            this.#buffered -= data.size;
            break;
          case "close":
            this.#finish(data.code, data.reason);
            break;
          case "error":
            this.#finish();
        }
      };
      addEventListener("pagehide", this.#abort);
      this.#timer = window.setTimeout(this.#abort, 20000);
      worker.controller?.postMessage({ type: "websocket", url: url.href, protocols }, [port2]);
    }

    #abort = () => {
      this.#channel.port1.postMessage({ type: "abort" });
      this.#finish();
    };

    #finish(code = 1006, reason = "") {
      if (this.#state === 3) return;
      clearTimeout(this.#timer);
      removeEventListener("pagehide", this.#abort);
      this.#finished.abort();
      this.#state = 3;
      this.#channel.port1.close();
      if (code === 1006) this.dispatchEvent(new Event("error"));
      this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean: code !== 1006 }));
    }

    get url() {
      return this.#url;
    }
    get protocol() {
      return this.#protocol;
    }
    get readyState() {
      return this.#state;
    }
    get bufferedAmount() {
      return this.#buffered;
    }
    get extensions() {
      return "";
    }
    get binaryType() {
      return this.#binary;
    }
    set binaryType(value) {
      if (value === "arraybuffer" || value === "blob") this.#binary = value;
    }
    get [Symbol.toStringTag]() {
      return "WebSocket";
    }

    /** @param {string | Blob | ArrayBuffer | ArrayBufferView} data */
    send(data) {
      if (this.#state === 0) throw new DOMException("Still connecting", "InvalidStateError");
      const value = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
        : data instanceof ArrayBuffer
          ? new Uint8Array(data.slice(0))
          : data instanceof Blob
            ? data
            : String(data).toWellFormed();
      const size =
        typeof value === "string"
          ? encoder.encode(value).length
          : value instanceof Blob
            ? value.size
            : value.length;
      this.#buffered += size;
      if (this.#state !== 1) return;
      this.#channel.port1.postMessage(
        { type: "send", value, size },
        value instanceof Uint8Array ? [value.buffer] : [],
      );
    }

    close(code = 1000, reason = "") {
      if (code !== 1000 && (!Number.isInteger(code) || code < 3000 || code > 4999))
        throw new DOMException("Invalid close code", "InvalidAccessError");
      if (encoder.encode(reason).length > 123)
        throw new DOMException("Close reason exceeds 123 bytes", "SyntaxError");
      if (this.#state >= 2) return;
      const connecting = this.#state === 0;
      this.#state = 2;
      if (connecting) return void window.setTimeout(this.#abort, 0);
      this.#channel.port1.postMessage({ type: "close", code, reason });
      this.#timer = window.setTimeout(this.#abort, 10000);
    }
  }

  for (const name of ["open", "message", "close", "error"]) {
    const handlers = new WeakMap();
    Object.defineProperty(GuestSocket.prototype, "on" + name, {
      configurable: true,
      enumerable: true,
      get() {
        return handlers.get(this) ?? null;
      },
      set(value) {
        this.removeEventListener(name, handlers.get(this));
        handlers.delete(this);
        if (typeof value === "function") {
          handlers.set(this, value);
          this.addEventListener(name, value);
        }
      },
    });
  }
  for (const name of /** @type {const} */ (["CONNECTING", "OPEN", "CLOSING", "CLOSED"])) {
    Object.defineProperty(GuestSocket.prototype, name, { value: Native[name], enumerable: true });
  }

  // Keep the native constructor for connections outside this guest origin.
  window.WebSocket = new Proxy(Native, {
    construct(target, args, new_target) {
      let url;
      try {
        url = new URL(args[0], document.baseURI);
      } catch {
        throw new DOMException("Invalid WebSocket URL", "SyntaxError");
      }
      if (url.protocol === "https:") url.protocol = "wss:";
      if (url.protocol === "http:") url.protocol = "ws:";
      if (url.origin !== origin) return Reflect.construct(target, args, new_target);
      const protocols =
        args[1] === undefined
          ? []
          : typeof args[1] === "string"
            ? [args[1]]
            : Array.from(args[1], String);
      if (
        !args.length ||
        url.href.includes("#") ||
        url.username ||
        url.password ||
        new Set(protocols).size !== protocols.length ||
        protocols.some((p) => !token.test(p))
      )
        throw new DOMException("Invalid WebSocket URL or protocols", "SyntaxError");
      return new GuestSocket(url, protocols);
    },
    has(target, key) {
      return key === Symbol.for("lowland.websocket") || key in target;
    },
    get(target, key, receiver) {
      if (key === Symbol.hasInstance)
        return (/** @type {unknown} */ value) =>
          value instanceof GuestSocket || value instanceof Native;
      return Reflect.get(target, key, receiver);
    },
  });
})();
