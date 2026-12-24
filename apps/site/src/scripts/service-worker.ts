// SPDX-License-Identifier: MIT

const serviceWorker = self as unknown as ServiceWorkerGlobalScope;

const types: Record<string, string> = {
  css: "text/css; charset=utf-8",
  erofs: "application/octet-stream",
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  mjs: "text/javascript; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  webmanifest: "application/manifest+json",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
};

// Some browsers move an isolated page to a new process when its reply arrives. WebKit can cancel
// the page if the reply overtakes its own message that the load started, and the tab then loads
// for ever. Nothing here can see that message, so give it time. In tests on an overloaded computer,
// 5 ms was still too short once in 1,495 loads, and 20 ms never was.
const pageDelay = 20;

function contentType(name: string): string {
  const extension = name.split(".").at(-1)?.toLowerCase();
  return (extension === undefined ? undefined : types[extension]) ?? "application/octet-stream";
}

async function bootFile(pathname: string): Promise<File | undefined> {
  const path = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  const parts = path.slice(1).split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return undefined;

  let directory = await navigator.storage.getDirectory();
  directory = await directory.getDirectoryHandle("boot");
  // apk can write the installed page before the root filesystem is ready.
  // The live installer removes this marker only after a clean unmount.
  try {
    await directory.getDirectoryHandle(".installing");
    return undefined;
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  }
  for (const part of parts.slice(0, -1)) {
    directory = await directory.getDirectoryHandle(part);
  }
  return await (await directory.getFileHandle(parts.at(-1)!)).getFile();
}

async function liveRequest(event: FetchEvent, url: URL): Promise<boolean> {
  if (url.searchParams.get("live") === "1") return true;
  if (event.request.mode === "navigate" || !event.clientId) return false;
  const client = await serviceWorker.clients.get(event.clientId);
  return client !== undefined && new URL(client.url).searchParams.get("live") === "1";
}

// Guest pages share this site and can set cookies for it, enough that the host
// rejects every request. The site itself uses none.
async function serve(event: FetchEvent): Promise<Response> {
  const { request } = event;
  const url = new URL(request.url);
  if (
    url.origin !== serviceWorker.location.origin ||
    !["GET", "HEAD"].includes(request.method) ||
    url.pathname === serviceWorker.location.pathname ||
    (await liveRequest(event, url))
  ) {
    return fetch(request, { credentials: "omit" });
  }

  try {
    const file = await bootFile(url.pathname);
    if (!file) return fetch(request, { credentials: "omit" });
    let body: File | ArrayBuffer = file;
    if (request.destination === "document") {
      await new Promise((resolve) => setTimeout(resolve, pageDelay));
      // WebKit can also lose a file on its way to the new process, so send its contents.
      body = await file.arrayBuffer();
    }
    return new Response(request.method === "HEAD" ? null : body, {
      headers: {
        "Content-Type": contentType(file.name),
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  } catch {
    return fetch(request, { credentials: "omit" });
  }
}

serviceWorker.addEventListener("fetch", (event) => event.respondWith(serve(event)));
