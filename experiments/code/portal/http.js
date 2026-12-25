// Every guest port on the page's own origin, under /_guest/PORT/, for a host
// with one address whose pages may only frame themselves. In place of
// origins.ts. A pane can reach the page around it here, so: demos only.
import { connectBridge } from "./client.js";

export function siteHandler(handle) {
  return Object.assign(async (request) => {
    const response = await handle(request);
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  }, handle);
}

export function guestOrigins(handler) {
  const handlers = new Map();
  function split(href) {
    const url = new URL(href);
    const [, port, path] = /^\/_guest\/(\d+)(\/.*)$/.exec(url.pathname);
    if (!handlers.has(port)) handlers.set(port, handler(Number(port)));
    url.pathname = path;
    return [handlers.get(port), url];
  }
  const bridge = connectBridge({
    origin: location.origin,
    fetch: Object.assign(
      (request) => {
        const [handle, url] = split(request.url);
        return handle({ ...request, url: url.href });
      },
      {
        webSocket(target, options) {
          const [handle, url] = split(target.href);
          return handle.webSocket(url, options);
        },
      },
    ),
  });
  return {
    async acquire(port) {
      await bridge.ready;
      return { origin: `${location.origin}/_guest/${port}`, release() {} };
    },
    close: bridge.close,
  };
}
