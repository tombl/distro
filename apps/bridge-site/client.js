// @ts-check
/** @typedef {Pick<Request, "url" | "method" | "headers" | "body" | "signal">} GuestRequest */
/** @typedef {((request: GuestRequest) => Promise<Response>) & Partial<Pick<import("lowland/network").HttpHandler, "webSocket">>} Handler */
/**
 * Serve a family of guest origins from one VM page, binding each origin lazily
 * the first time a cold navigation demands it. The main-origin app imports it source-form (no build step). See
 * readme.md for the demand/bind/recover flow.
 *
 * The family is derived from `hub`: a guest origin is the hub origin with the
 * "hub" label replaced by a canonical decimal port (1..65535, no leading
 * zeroes). The hub, the guests, and this page must all be same-site, or the
 * browser partitions the rendezvous BroadcastChannel and the guests' service
 * workers away.
 *
 * Exactly one VM tab is the provider: a Web Lock keyed to the hub is held for
 * this handle's lifetime, so later tabs wait on the lock rather than racing to
 * answer the same demand.
 *
 * Call this once the guest can serve. Navigating a guest origin never starts
 * anything — like localhost, a port with no listener answers each request with
 * the handler's connection-refused error. The factory is synchronous by design:
 * binding must be instant, or a slow warm-up races the service worker's dead-VM
 * relay timeout and cold tabs loop through spurious timeout pages.
 *
 * @param {object} options
 * @param {string} options.hub hub origin, e.g. "https://hub.localhost.low.land"
 * @param {(port: number) => Handler} options.fetch
 *   per-origin handler factory, given a demanded origin's port.
 * @returns {{ close(): void }}
 */
export function serveGuest({ hub, fetch }) {
  const hubUrl = new URL(hub);
  // Everything after the first host label, e.g. ".localhost.low.land", shared by
  // the hub and every guest origin.
  const suffix = hubUrl.hostname.slice(hubUrl.hostname.indexOf("."));

  /** @type {Map<string, { close(): void }>} full guest origin -> its binding */
  const bindings = new Map();
  let closed = false;
  /** @type {(() => void) | null} resolves to release the provider Web Lock */
  let release = null;
  /** @type {HTMLIFrameElement | null} */
  let provider = null;

  /** @param {string} origin @returns {number | null} guest TCP port, if in-family */
  function portFor(origin) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      return null;
    }
    if (url.protocol !== hubUrl.protocol || url.port !== hubUrl.port) return null;
    const dot = url.hostname.indexOf(".");
    if (dot < 0 || url.hostname.slice(dot) !== suffix) return null;
    const label = url.hostname.slice(0, dot);
    if (!/^[1-9]\d*$/.test(label)) return null;
    const port = Number(label);
    return port <= 65535 ? port : null;
  }

  /** @param {string} origin full guest origin the hub relayed a demand for */
  function bind(origin) {
    const port = portFor(origin);
    // Validate then key the map by full origin; duplicate demands are no-ops, so
    // a lost or repeated broadcast is harmless.
    if (port === null || bindings.has(origin)) return;
    bindings.set(origin, connectBridge({ origin, fetch: fetch(port) }));
  }

  /** @param {MessageEvent} event */
  function onMessage(event) {
    if (event.source !== provider?.contentWindow || event.origin !== hubUrl.origin) return;
    if (event.data?.version !== 1 || event.data.type !== "demand") return;
    bind(event.data.origin);
  }

  navigator.locks.request(`linux-bridge-provider:${hubUrl.origin}`, { mode: "exclusive" }, () => {
    if (closed) return;
    // Hold the lock (and stay the provider) until close() resolves this promise.
    return new Promise((resolve) => {
      release = () => resolve(undefined);
      provider = document.createElement("iframe");
      provider.hidden = true;
      provider.src = `${hubUrl.origin}/_bridge/provider.html`;
      provider.addEventListener("load", () => {
        // Hand the provider our origin so it posts demands only back to us.
        provider?.contentWindow?.postMessage({ version: 1, type: "hello" }, hubUrl.origin);
      });
      window.addEventListener("message", onMessage);
      document.body.appendChild(provider);
    });
  });

  return {
    close() {
      closed = true;
      window.removeEventListener("message", onMessage);
      provider?.remove();
      provider = null;
      for (const binding of bindings.values()) binding.close();
      bindings.clear();
      release?.();
    },
  };
}

/**
 * Bind one full guest origin to one handler: embed a hidden /_bridge/bridge.html
 * iframe of that origin, and on each bridge:ready relay a fresh MessagePort to
 * its service worker. serveGuest creates one of these per
 * demanded origin and keeps it for the tab's lifetime — it is also the durable
 * client that repairs the origin's worker if it restarts.
 *
 * @param {object} options
 * @param {string} options.origin guest origin, e.g. "https://8080.localhost.low.land"
 * @param {Handler} options.fetch serves the guest
 * @returns {{ ready: Promise<void>, close(): void }}
 */
export function connectBridge({ origin, fetch }) {
  /** @type {PromiseWithResolvers<void>} */
  const ready = Promise.withResolvers();
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.src = `${origin}/_bridge/bridge.html`;

  /** @type {MessagePort | null} */
  let port = null;
  /** @type {Set<AbortController>} */
  const sockets = new Set();

  /** @param {MessagePort} incoming @param {string} lock */
  function serve(incoming, lock) {
    port?.close();
    port = incoming;
    incoming.onmessage = async ({ data }) => {
      // Wait until the worker has replaced any previous VM's port.
      if (data.type === "bound") return ready.resolve(undefined);
      const { url, method, headers, body, reply } = data;
      if (data.type === "websocket") {
        const controller = new AbortController();
        sockets.add(controller);
        try {
          await relay_socket(fetch, origin, url, data.protocols, reply, lock, controller);
        } finally {
          sockets.delete(controller);
        }
        return;
      }
      try {
        // The worker already buffered the bytes. Constructing a browser
        // Request would discard Content-Length, which CGI uses to read stdin.
        const fields = new Headers(headers);
        fields.delete("content-length");
        fields.delete("transfer-encoding");
        if (body || method === "POST" || method === "PUT" || method === "PATCH") {
          fields.set("content-length", String(body?.byteLength ?? 0));
        }
        const response = await fetch({
          url,
          method,
          headers: fields,
          body: body ? new Response(body).body : null,
          signal: new AbortController().signal,
        });
        const { body: stream } = response;
        const direct = stream && transfers_streams() ? stream : null;
        if (stream && !direct) relay_body(stream, reply);
        reply.postMessage(
          {
            type: "response",
            websocket: !!fetch.webSocket,
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers],
            body: direct,
            chunked: !!stream && !direct,
          },
          direct ? [direct] : [],
        );
      } catch (error) {
        const message =
          error && typeof error === "object" && "message" in error ? error.message : error;
        reply.postMessage({ type: "error", message: String(message ?? error) });
      }
    };
  }

  /** @param {MessageEvent} event */
  function onMessage(event) {
    const target = iframe.contentWindow;
    if (!target || event.source !== target || event.origin !== origin) return;
    if (event.data?.type !== "bridge:ready") return;
    // A fresh channel per ready covers both startup and service-worker restarts.
    const channel = new MessageChannel();
    serve(channel.port1, event.data.lock);
    target.postMessage({ type: "bridge:port" }, origin, [channel.port2]);
  }

  // Without this the worker finds out only when a request times out.
  const released = () => port?.postMessage({ type: "closed" });

  window.addEventListener("message", onMessage);
  window.addEventListener("pagehide", released);
  document.body.appendChild(iframe);

  return {
    ready: ready.promise,
    close() {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", released);
      released();
      port?.close();
      for (const socket of sockets) socket.abort();
      iframe.remove();
    },
  };
}

// Safari before 27 can't transfer a stream to the service worker.
/** @type {boolean | undefined} */
let transferable;
function transfers_streams() {
  if (transferable === undefined) {
    try {
      const stream = new ReadableStream();
      structuredClone(stream, { transfer: [stream] });
      transferable = true;
    } catch {
      transferable = false;
    }
  }
  return transferable;
}

// The worker asks for each chunk, so a slow reader slows the guest down too.
/**
 * @param {ReadableStream<Uint8Array>} body
 * @param {MessagePort} port
 */
function relay_body(body, port) {
  const reader = body.getReader();
  port.onmessage = async ({ data }) => {
    try {
      if (data.type === "cancel") {
        port.close();
        await reader.cancel();
        return;
      }
      const { done, value } = await reader.read();
      if (!done) {
        // A chunk can be a view of a buffer that others still use.
        const chunk = value.slice();
        port.postMessage({ type: "chunk", chunk }, [chunk.buffer]);
        return;
      }
      port.postMessage({ type: "end" });
    } catch (error) {
      port.postMessage({ type: "error", message: String(error) });
    }
    port.close();
  };
}

// The service worker only transfers this port. A worker restart must not
// interrupt a socket or move it to a different guest.
/**
 * @param {Handler} handler
 * @param {string} origin
 * @param {string} url
 * @param {string[]} protocols
 * @param {MessagePort} port
 * @param {string} lock free once this page has gone
 * @param {AbortController} controller
 */
async function relay_socket(handler, origin, url, protocols, port, lock, controller) {
  let deadline = setTimeout(() => controller.abort(), 15000);
  port.onmessage = () => controller.abort();
  try {
    const target = new URL(url);
    if (!handler.webSocket || target.origin !== origin.replace(/^http/, "ws"))
      throw new Error("Unbound WebSocket origin");
    const events = handler.webSocket(target, { origin, protocols, signal: controller.signal });
    for await (const socket of events) {
      if (socket.type === "open") {
        clearTimeout(deadline);
        let pending = Promise.resolve();
        port.onmessage = ({ data }) => {
          if (data.type === "abort") return controller.abort();
          // Blob conversion and TCP writes must preserve send order.
          pending = pending
            .then(async () => {
              if (data.type === "close") {
                deadline = setTimeout(() => controller.abort(), 5000);
                await socket.close(data.code, data.reason);
              } else {
                const value = data.value;
                await socket.send(
                  value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : value,
                );
                port.postMessage({ type: "sent", size: data.size });
              }
            })
            .catch(() => controller.abort());
        };
        port.postMessage({ type: "open", protocol: socket.protocol, lock });
      } else if (socket.type === "message") {
        port.postMessage(socket, typeof socket.data === "string" ? [] : [socket.data.buffer]);
      } else {
        port.postMessage(socket);
      }
    }
  } catch {
    port.postMessage({ type: "error" });
  } finally {
    clearTimeout(deadline);
    port.close();
  }
}
