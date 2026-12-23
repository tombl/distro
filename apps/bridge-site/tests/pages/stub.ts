// The main page: the bridge wired to a stub handler that echoes the request
// and streams its body back, keyed on the demanded port.
import { serveGuest } from "@lowland/bridge-site/client";
import { hubOrigin } from "./hub.js";

let endless_cancelled = false;

function body(path: string) {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve));
      if (path === "/broken" && sent === 2) return controller.error(new Error("guest stopped"));
      if (path === "/large" && sent === 40) return controller.close();
      const chunk = new Uint8Array(65536).fill(sent++);
      // Only part of the buffer, as when the guest's packets share one.
      controller.enqueue(chunk.subarray(0, 65000));
    },
    cancel() {
      endless_cancelled = true;
    },
  });
}

// One VM page, every guest origin in the family bound lazily on first demand.
// The stub echoes the demanded port so tests can assert the origin->port map.
const bridge = serveGuest({
  hub: hubOrigin,
  fetch: (port) => async (request) => {
    const url = new URL(request.url);
    // A magic path the guest-error test hits: throwing is how a real guest
    // with nothing listening on its port surfaces.
    if (url.pathname === "/boom") throw new Error("nothing listening on guest port " + port);
    if (["/large", "/broken", "/endless"].includes(url.pathname))
      return new Response(body(url.pathname));
    const info = JSON.stringify({
      port,
      path: url.pathname + url.search,
      method: request.method,
      length: request.headers.get("content-length"),
      body: await new Response(request.body).text(),
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(info));
        controller.enqueue(encoder.encode("::chunk::"));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "application/json", "x-bridge-stub": "yes" },
    });
  },
});

// What specs drive through page.evaluate(); hooks.d.ts types them.
export const hooks = {
  bridgeOrigin: hubOrigin,
  endlessCancelled: () => endless_cancelled,
  closeBridge: () => bridge.close(),
  iframeCount: () => document.querySelectorAll("iframe").length,
};
Object.assign(globalThis, hooks);
