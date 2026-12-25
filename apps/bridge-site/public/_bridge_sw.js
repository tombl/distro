// @ts-check

// `self`, typed as the service worker global it is at runtime.
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

/** @type {MessagePort | null} */
let bridgePort = null;
/** @type {Promise<MessagePort | null> | null} shared in-flight port acquisition */
let acquiring = null;
/** @type {(() => void) | null} wakes the current acquisition when a port lands */
let onPort = null;

sw.addEventListener("install", () => sw.skipWaiting());
sw.addEventListener("activate", (event) => event.waitUntil(sw.clients.claim()));

sw.addEventListener("message", (event) => {
  const { data, ports } = event;
  if (data?.type === "websocket" && ports[0]) {
    const reply = ports[0];
    event.waitUntil(
      acquirePort().then((port) => {
        if (port)
          port.postMessage({ type: "websocket", url: data.url, protocols: data.protocols, reply }, [
            reply,
          ]);
        else reply.postMessage({ type: "error" });
      }),
    );
    return;
  }
  if (data?.type !== "bridge:port" || !ports[0]) return;
  const port = ports[0];
  bridgePort = port;
  port.onmessage = ({ data }) => {
    if (data.type === "closed" && bridgePort === port) bridgePort = null;
  };
  port.postMessage({ type: "bound" });
  onPort?.();
});

sw.addEventListener("fetch", (event) => {
  const { pathname } = new URL(event.request.url);
  // The connecting page only needs to know when it can reload into guest content.
  if (pathname === "/_bridge/status") {
    event.respondWith(Response.json({ connected: bridgePort !== null }));
    return;
  }
  // Everything belongs to the guest site except the bridge's own namespace
  // (/_bridge/* and this script), so hosted content can claim any path — even
  // /sw.js.
  if (pathname.startsWith("/_bridge")) return;
  event.respondWith(proxy(event.request));
});

// The page embedding a guest is cross-origin isolated. Without these headers
// the browser replaces our own error document with a blank frame.
const embeddable = {
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

async function unavailable() {
  const page = await fetch("/index.html", { cache: "no-store" });
  return new Response(page.body, {
    status: 503,
    headers: { ...embeddable, "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Ask any open bridge client to relay a fresh port, coalescing concurrent
 * callers onto one attempt so a burst of requests doesn't each ask.
 * @returns {Promise<MessagePort | null>}
 */
function acquirePort() {
  if (bridgePort) return Promise.resolve(bridgePort);
  if (!acquiring) {
    acquiring = (async () => {
      const landed = new Promise((resolve) => (onPort = () => resolve(undefined)));
      const clients = await sw.clients.matchAll({ includeUncontrolled: true });
      for (const client of clients) client.postMessage({ type: "bridge:need-port" });
      // A VM page embeds bridge.html. While it does, it will answer once it is
      // free, and a script that got a 503 meanwhile would never be asked for again.
      const bound = clients.some(({ url }) => new URL(url).pathname === "/_bridge/bridge.html");
      await Promise.race([
        landed,
        new Promise((resolve) => setTimeout(resolve, bound ? 15_000 : 1000)),
      ]);
      onPort = null;
      acquiring = null;
      return bridgePort;
    })();
  }
  return acquiring;
}

/** @param {Request} request */
async function proxy(request) {
  const port = await acquirePort();
  if (!port) return unavailable();

  const buffer = await request.arrayBuffer();
  const body = buffer.byteLength ? buffer : null;
  const reply = new MessageChannel();
  port.postMessage(
    {
      type: "request",
      url: request.url,
      method: request.method,
      headers: [...request.headers],
      body,
      reply: reply.port2,
    },
    body ? [reply.port2, body] : [reply.port2],
  );

  const message = await receive(reply.port1);
  if (!message) {
    // Timed out: the port is presumed dead (its VM page stopped answering
    // mid-connection). Drop it only if it's still the current one — a newer port
    // may have arrived while this older request was timing out.
    if (bridgePort === port) {
      port.close();
      bridgePort = null;
    }
    return unavailable();
  }
  if (message.type === "error") {
    return new Response(`Guest request failed: ${message.message}`, {
      status: 502,
      headers: { ...embeddable, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const headers = new Headers(message.headers);
  let body_stream = message.chunked ? chunks(reply.port1) : message.body;
  if (
    message.websocket &&
    request.mode === "navigate" &&
    body_stream &&
    message.status !== 206 &&
    /^text\/html(?:\s*;|$)/i.test(headers.get("content-type") ?? "") &&
    !headers.has("content-encoding")
  ) {
    headers.delete("content-length");
    body_stream = inject(body_stream);
  }
  return new Response(body_stream, {
    status: message.status,
    statusText: message.statusText,
    headers,
  });
}

/** @param {MessagePort} port */
function receive(port) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 15_000);
    port.onmessage = ({ data }) => {
      clearTimeout(timer);
      resolve(data);
    };
  });
}

// The body of a response whose page can't transfer a stream: ask for each chunk.
/** @param {MessagePort} port @returns {ReadableStream<Uint8Array>} */
function chunks(port) {
  return new ReadableStream({
    pull(controller) {
      return new Promise((resolve) => {
        port.onmessage = ({ data }) => {
          if (data.type === "chunk") controller.enqueue(data.chunk);
          else {
            if (data.type === "end") controller.close();
            else controller.error(new TypeError(data.message));
            port.close();
          }
          resolve();
        };
        port.postMessage({ type: "pull" });
      });
    },
    cancel() {
      port.onmessage = null;
      port.postMessage({ type: "cancel" });
      port.close();
    },
  });
}

// Preserve a leading HTML doctype (including across chunk boundaries).
// Only inspect a bounded prefix. Pass the remaining bytes through untouched.
/** @param {ReadableStream<Uint8Array>} body */
function inject(body) {
  const script = new TextEncoder().encode('<script src="/_bridge/websocket.js"></script>');
  const prefix = new Uint8Array(1024);
  let used = 0;
  let inserted = false;
  /** @param {TransformStreamDefaultController<Uint8Array>} controller */
  function insert(controller) {
    const text = new TextDecoder("latin1").decode(prefix.subarray(0, used));
    const bom = prefix[0] === 239 && prefix[1] === 187 && prefix[2] === 191 ? 3 : 0;
    const offset = bom + (/^\s*<!doctype\s+html[^>]*>/i.exec(text.slice(bom))?.[0].length ?? 0);
    if (offset) controller.enqueue(prefix.subarray(0, offset));
    controller.enqueue(script);
    if (offset < used) controller.enqueue(prefix.subarray(offset, used));
    inserted = true;
  }
  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        if (inserted) return controller.enqueue(chunk);
        const n = Math.min(prefix.length - used, chunk.length);
        prefix.set(chunk.subarray(0, n), used);
        used += n;
        if (used === prefix.length || chunk.includes(62)) insert(controller);
        if (n < chunk.length) controller.enqueue(chunk.subarray(n));
      },
      flush(controller) {
        if (!inserted) insert(controller);
      },
    }),
  );
}
