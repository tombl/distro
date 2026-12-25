/**
 * Serve a family of guest origins from one VM page, binding each origin lazily
 * the first time a cold navigation demands it. This is the only public entry
 * point; the main-origin app imports it source-form (no build step). See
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
 * @param {(port: number) => (request: import("lowland/network").GuestRequest) => Promise<Response>} options.fetch
 *   per-origin handler factory, given a demanded origin's port.
 * @returns {{ close(): void }}
 */
export function serveGuest({ hub, fetch }) {
  const hub_url = new URL(hub);
  // Everything after the first host label, e.g. ".localhost.low.land", shared by
  // the hub and every guest origin.
  const suffix = hub_url.hostname.slice(hub_url.hostname.indexOf("."));

  /** @type {Map<string, { close(): void }>} full guest origin -> its binding */
  const bindings = new Map();
  let closed = false;
  /** @type {(() => void) | null} resolves to release the provider Web Lock */
  let release = null;
  /** @type {HTMLIFrameElement | null} */
  let provider = null;

  /** @param {string} origin @returns {number | null} guest TCP port, if in-family */
  function port_for(origin) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      return null;
    }
    if (url.protocol !== hub_url.protocol || url.port !== hub_url.port) return null;
    const dot = url.hostname.indexOf(".");
    if (dot < 0 || url.hostname.slice(dot) !== suffix) return null;
    const label = url.hostname.slice(0, dot);
    if (!/^[1-9]\d*$/.test(label)) return null;
    const port = Number(label);
    return port <= 65535 ? port : null;
  }

  /** @param {string} origin full guest origin the hub relayed a demand for */
  function bind(origin) {
    const port = port_for(origin);
    // Validate then key the map by full origin; duplicate demands are no-ops, so
    // a lost or repeated broadcast is harmless.
    if (port === null || bindings.has(origin)) return;
    bindings.set(origin, connect_bridge({ origin, fetch: fetch(port) }));
  }

  /** @param {MessageEvent} event */
  function on_message(event) {
    if (event.source !== provider?.contentWindow || event.origin !== hub_url.origin) return;
    if (event.data?.version !== 1 || event.data.type !== "demand") return;
    bind(event.data.origin);
  }

  navigator.locks.request(`linux-bridge-provider:${hub_url.origin}`, { mode: "exclusive" }, () => {
    if (closed) return;
    // Hold the lock (and stay the provider) until close() resolves this promise.
    return new Promise((resolve) => {
      release = resolve;
      provider = document.createElement("iframe");
      provider.hidden = true;
      provider.src = `${hub_url.origin}/_bridge/provider.html`;
      provider.addEventListener("load", () => {
        // Hand the provider our origin so it posts demands only back to us.
        provider?.contentWindow?.postMessage({ version: 1, type: "hello" }, hub_url.origin);
      });
      window.addEventListener("message", on_message);
      document.body.appendChild(provider);
    });
  });

  return {
    close() {
      closed = true;
      window.removeEventListener("message", on_message);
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
 * its service worker. Internal to serveGuest, which creates one of these per
 * demanded origin and keeps it for the tab's lifetime — it is also the durable
 * client that repairs the origin's worker if it restarts.
 *
 * @param {object} options
 * @param {string} options.origin guest origin, e.g. "https://8080.localhost.low.land"
 * @param {(request: import("lowland/network").GuestRequest) => Promise<Response>} options.fetch serves the guest
 * @returns {{ close(): void }}
 */
function connect_bridge({ origin, fetch }) {
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.src = `${origin}/_bridge/bridge.html`;

  /** @type {MessagePort | null} */
  let port = null;

  /** @param {MessagePort} incoming */
  function serve(incoming) {
    port?.close();
    port = incoming;
    incoming.onmessage = async ({ data }) => {
      const { url, method, headers, body, reply } = data;
      try {
        // The worker has already read the whole body, so its length is known. A Request
        // would drop Content-Length, and a CGI script needs it to read its input.
        const fields = new Headers(headers);
        if (body || ["POST", "PUT", "PATCH"].includes(method)) {
          fields.set("content-length", String(body?.byteLength ?? 0));
        }
        const response = await fetch({
          url,
          method,
          headers: fields,
          body: body && new Response(body).body,
          signal: new AbortController().signal,
        });
        reply.postMessage(
          {
            type: "response",
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers],
            body: response.body,
          },
          response.body ? [response.body] : [],
        );
      } catch (error) {
        reply.postMessage({ type: "error", message: String(error?.message ?? error) });
      }
    };
  }

  /** @param {MessageEvent} event */
  function on_message(event) {
    if (event.source !== iframe.contentWindow) return;
    if (event.data?.type !== "bridge:ready") return;
    // A fresh channel per ready covers both startup and service-worker restarts.
    const channel = new MessageChannel();
    serve(channel.port1);
    iframe.contentWindow.postMessage({ type: "bridge:port" }, origin, [channel.port2]);
  }

  window.addEventListener("message", on_message);
  document.body.appendChild(iframe);

  return {
    close() {
      window.removeEventListener("message", on_message);
      port?.close();
      iframe.remove();
    },
  };
}
