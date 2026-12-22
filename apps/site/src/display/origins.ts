// SPDX-License-Identifier: MIT
import { connectBridge, type GuestSiteHandle } from "@lowland/bridge-site/client";
import type { HttpHandler } from "lowland/network";

export type Pool = { origins: Record<number, string>; dynamic: string[] };

// The parent is cross-origin isolated. Apply the embedding policy at the
// transport boundary so a plain guest HTTP server needs no special headers.
export function siteHandler(handle: HttpHandler): HttpHandler {
  return Object.assign(async (request: Parameters<HttpHandler>[0]) => {
    // Synthetic fetch responses bypass the browser's HTTP content decoder.
    // Negotiate gzip explicitly so the guest can serve precompressed assets.
    const accepted = new Headers(request.headers);
    if (!accepted.has("range")) accepted.set("Accept-Encoding", "gzip");
    const { url, method, signal, body: input } = request;
    const response = await handle({ url, method, signal, body: input, headers: accepted });
    const headers = new Headers(response.headers);
    let body = response.body;
    if (body && headers.get("Content-Encoding") === "gzip") {
      headers.delete("Content-Encoding");
      headers.delete("Content-Length");
      body = body.pipeThrough(new DecompressionStream("gzip"));
    }
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    // Chromium treats two ports on an IP literal as different sites for CORP.
    headers.set(
      "Cross-Origin-Resource-Policy",
      location.hostname === "127.0.0.1" ? "cross-origin" : "same-site",
    );
    headers.set("Cache-Control", "no-store");
    return new Response(body, { status: response.status, headers });
  }, handle);
}

type Binding = {
  users: number;
  origin: string;
  bridge?: GuestSiteHandle;
  ready?: Promise<void>;
};

export function guestOrigins(handler: (port: number) => HttpHandler, pool?: Pool) {
  const active = new Map<number, Binding>();
  const free = pool?.dynamic.slice();
  let stopped = false;

  async function bind(binding: Binding, port: number) {
    const options = { origin: binding.origin, fetch: handler(port) };
    // A worker being replaced can lose its first port. Retry only that origin.
    for (const delay of [3000, 10000]) {
      if (stopped) break;
      const bridge = connectBridge(options);
      binding.bridge = bridge;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), delay);
      });
      const connected = await Promise.race([bridge.ready.then(() => true), timeout]);
      clearTimeout(timer);
      if (connected && !stopped) return;
      bridge.close();
    }
    throw new Error("Could not connect to " + binding.origin);
  }

  async function acquire(port: number, url?: URL) {
    if (stopped || url?.pathname.startsWith("/_bridge")) throw new Error("Unavailable guest URL");
    let binding = active.get(port);
    if (!binding) {
      const origin = pool
        ? (pool.origins[port] ?? free?.shift())
        : `https://${port}.localhost.low.land`;
      if (!origin) throw new Error("All preview origins are in use");
      binding = { origin, users: 0 };
      active.set(port, binding);
      binding.ready = bind(binding, port);
    }
    const slot = binding;
    slot.users++;
    function release() {
      if (--slot.users) return;
      active.delete(port);
      slot.bridge?.close();
      if (!pool?.origins[port]) free?.unshift(slot.origin);
    }
    try {
      await slot.ready;
      return { origin: slot.origin, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  function close() {
    stopped = true;
    for (const slot of active.values()) slot.bridge?.close();
    active.clear();
  }
  return { acquire, close };
}
