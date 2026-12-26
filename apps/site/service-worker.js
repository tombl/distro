// SPDX-License-Identifier: MIT

const types = {
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  mjs: "text/javascript; charset=utf-8",
  wasm: "application/wasm",
};

// WebKit moves an isolated page to a new process when its reply arrives. It can cancel the page if
// the reply overtakes its own message that the load started, and the tab then loads for ever.
// Nothing here can see that message, so give it time. In tests on an overloaded computer, 5 ms was
// still too short once in 1,495 loads, and 20 ms never was. The wait can go once the browsers we
// support have the fix for https://bugs.webkit.org/show_bug.cgi?id=325840.
const pageDelay = 20;

// Existing Firefox installations may still start this worker after the page
// becomes live-only. Retire their registration during the normal update cycle;
// see https://bugzilla.mozilla.org/show_bug.cgi?id=1613912.
if (navigator.userAgent.includes("Firefox/")) {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.registration.unregister()));
}

function contentType(name) {
  const extension = name.split(".").at(-1)?.toLowerCase();
  return types[extension] ?? "application/octet-stream";
}

function headers(name) {
  return {
    "Content-Type": contentType(name),
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

async function bootFile(pathname) {
  const path = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  const parts = path.slice(1).split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return undefined;

  let directory = await navigator.storage.getDirectory();
  directory = await directory.getDirectoryHandle("boot");
  for (const part of parts.slice(0, -1)) {
    directory = await directory.getDirectoryHandle(part);
  }
  return await (await directory.getFileHandle(parts.at(-1))).getFile();
}

// Every program that a guest starts loads the library's modules again, but an upgrade in the guest
// deletes the build that is running. If the user edited index.html, the next boot needs that build
// too, as apk leaves the page alone. So keep a copy of each build's files, in a cache of its own.
// `kept` only saves work while a file stays the same on the disk: the browser may stop this worker
// at any time.
const kept = new Map();

async function readAsset(event, build, url, file) {
  const { lastModified, size } = file;
  const known = kept.get(url);
  if (known?.lastModified === lastModified && known.size === size) return known.body ?? file;
  const body = await file.arrayBuffer();
  // The kernel is 6 MB and loads once a boot, so only modules stay in memory.
  kept.set(url, { lastModified, size, body: url.endsWith(".js") ? body : undefined });
  event.waitUntil(keepAsset(build, url, new Response(body, { headers: headers(url) })));
  return body;
}

async function keepAsset(build, url, response) {
  try {
    await (await caches.open(build)).put(url, response);
    // A page opens the disk before it starts a machine, and only one page can have it open. So
    // once a build starts a machine, no other build is running.
    if (!url.endsWith("/machine/worker.js")) return;
    for (const name of await caches.keys()) {
      if (!name.startsWith("/static/") || name === build) continue;
      await caches.delete(name);
      kept.clear();
    }
  } catch {
    kept.delete(url);
  }
}

async function liveRequest(event, url) {
  if (url.searchParams.get("live") === "1") return true;
  if (!event.clientId) return false;
  const client = await self.clients.get(event.clientId);
  return client !== undefined && new URL(client.url).searchParams.get("live") === "1";
}

async function serve(event) {
  const { request } = event;
  const url = new URL(request.url);
  if (
    url.origin !== location.origin ||
    !["GET", "HEAD"].includes(request.method) ||
    url.pathname === "/service-worker.js" ||
    (await liveRequest(event, url))
  ) {
    return fetch(request);
  }

  const [build] = url.pathname.match(/^\/static\/[^/]+(?=\/)/) ?? [];
  try {
    const file = await bootFile(url.pathname);
    if (!file) return fetch(request);
    let body = build ? await readAsset(event, build, url.href, file) : file;
    if (request.destination === "document") {
      await new Promise((resolve) => setTimeout(resolve, pageDelay));
      // WebKit can also lose a file on its way to the new process, so send its contents.
      body = await file.arrayBuffer();
    }
    return new Response(request.method === "HEAD" ? null : body, { headers: headers(file.name) });
  } catch {
    return (build && (await caches.match(url.href).catch(() => {}))) || fetch(request);
  }
}

self.addEventListener("fetch", (event) => event.respondWith(serve(event)));
