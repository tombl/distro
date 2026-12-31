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
const page_delay = 20;

// Existing Firefox installations may still start this worker after the page
// becomes live-only. Retire their registration during the normal update cycle;
// see https://bugzilla.mozilla.org/show_bug.cgi?id=1613912.
if (navigator.userAgent.includes("Firefox/")) {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.registration.unregister()));
}

function content_type(name) {
  const extension = name.split(".").at(-1)?.toLowerCase();
  return types[extension] ?? "application/octet-stream";
}

async function boot_file(pathname) {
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

async function live_request(event, url) {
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
    (await live_request(event, url))
  ) {
    return fetch(request);
  }

  try {
    const file = await boot_file(url.pathname);
    if (!file) return fetch(request);
    let body = file;
    if (request.destination === "document") {
      await new Promise((resolve) => setTimeout(resolve, page_delay));
      // WebKit can also lose a file on its way to the new process, so send its contents.
      body = await file.arrayBuffer();
    }
    return new Response(request.method === "HEAD" ? null : body, {
      headers: {
        "Content-Type": content_type(file.name),
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  } catch {
    return fetch(request);
  }
}

self.addEventListener("fetch", (event) => event.respondWith(serve(event)));
