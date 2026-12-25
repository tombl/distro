// SPDX-License-Identifier: MIT
import { connectBridge, type GuestSiteHandle } from "@lowland/bridge-site/client";
import type { HttpHandler } from "lowland/network";

export type Pool = { origins: Record<number, string>; dynamic: string[] };

// The parent is cross-origin isolated. Apply the embedding policy at the
// transport boundary so a plain guest HTTP server needs no special headers.
export function siteHandler(handle: HttpHandler): HttpHandler {
  return Object.assign(async (request: Parameters<HttpHandler>[0]) => {
    const response = await handle(request);
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    // Chromium treats two ports on an IP literal as different sites for CORP.
    headers.set(
      "Cross-Origin-Resource-Policy",
      location.hostname === "127.0.0.1" ? "cross-origin" : "same-site",
    );
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  }, handle);
}

type Binding = {
  users: number;
  keep?: boolean;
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
      if (--slot.users || slot.keep) return;
      active.delete(port);
      slot.bridge?.close();
      if (!pool?.origins[port]) free?.unshift(slot.origin);
    }
    try {
      await slot.ready;
      // A tab may show the same server as this window, and lives longer. Linux
      // picks ports from 32768 up for apps that serve only their own window.
      slot.keep = !pool && port < 32768;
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
