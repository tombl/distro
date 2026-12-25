#!/usr/bin/env node
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { test_asset } from "../../scripts/test-assets.ts";

const here = dirname(fileURLToPath(import.meta.url));
const public_dir = join(here, "public");

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
};

// Bridge origin: the static files from public/. The frame documents need CORP
// so the COEP main page can embed them; production hosts must set the same
// headers described in readme.md.
let hub_origin;
const bridge = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, hub_origin).pathname);
  let relative = normalize(pathname === "/" ? "index.html" : pathname.slice(1));
  let path = join(public_dir, relative);
  if (!path.startsWith(`${public_dir}/`)) return void response.writeHead(403).end();
  try {
    if (!statSync(path).isFile()) throw new Error("not a file");
  } catch {
    // Any other path is the not-connected page, mirroring Cloudflare Pages'
    // SPA fallback: before the worker installs, every navigation lands here.
    relative = "index.html";
    path = join(public_dir, relative);
  }
  const headers = {
    "Content-Type": types[extname(path)] ?? "application/octet-stream",
  };
  if (
    relative === "_bridge/bridge.html" ||
    relative === "_bridge/bridge.js" ||
    relative === "_bridge/provider.html" ||
    relative === "_bridge/requester.html"
  ) {
    headers["Cross-Origin-Resource-Policy"] = "cross-origin";
    headers["Cross-Origin-Embedder-Policy"] = "require-corp";
  }
  response.writeHead(200, headers);
  createReadStream(path).pipe(response);
});

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}

const bridge_port = await listen(bridge);
// The rendezvous hub origin the VM page derives its guest family from. Guests
// are this origin with the "hub" label swapped for a port.
hub_origin = `http://hub.bridge.localhost:${bridge_port}`;
console.log(`Bridge listening on ${hub_origin}`);

// Main origin: the cross-origin-isolated page that hosts the VM. It embeds the
// bridge with a stub handler that echoes the request and streams its body back.
const client_js = readFileSync(join(here, "client.js"));
const main_page = `<!doctype html>
<meta charset="utf-8" />
<title>bridge test</title>
<script type="module">
  import { serveGuest } from "/client.js";
  // One VM page, every guest origin in the family bound lazily on first demand.
  // The stub echoes the demanded port so tests can assert the origin->port map.
  const bridge = serveGuest({
    hub: ${JSON.stringify(hub_origin)},
    fetch: (port) => async (request) => {
      const url = new URL(request.url);
      // A magic path the guest-error test hits: throwing is how a real guest
      // with nothing listening on its port surfaces.
      if (url.pathname === "/boom") throw new Error("nothing listening on guest port " + port);
      const info = JSON.stringify({
        port,
        path: url.pathname + url.search,
        method: request.method,
        body: new TextDecoder().decode(await new Response(request.body).arrayBuffer()),
      });
      const stream = new ReadableStream({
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
  globalThis.closeBridge = () => bridge.close();
  globalThis.bridgeOrigin = ${JSON.stringify(hub_origin)};
  globalThis.iframeCount = () => document.querySelectorAll("iframe").length;
</script>
`;

// The guest.spec.js page: boots a real VM, so it also needs the built workspace
// packages and the guest root image from the test assets.
const vm_page = readFileSync(join(here, "tests", "vm.html"), "utf8").replaceAll(
  "__HUB_ORIGIN__",
  hub_origin,
);
const main = createServer(async (request, response) => {
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
  };
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  if (pathname === "/client.js") {
    response.writeHead(200, { ...headers, "Content-Type": types[".js"] }).end(client_js);
    return;
  }
  if (pathname === "/vm.html") {
    response.writeHead(200, { ...headers, "Content-Type": types[".html"] }).end(vm_page);
    return;
  }
  if (pathname === "/rootfs.erofs") {
    let path;
    try {
      path = await test_asset("rootfs.erofs");
    } catch (error) {
      console.error("failed to build rootfs.erofs:", error.stderr ?? error);
      return void response.writeHead(500).end();
    }
    try {
      if (!statSync(path).isFile()) throw new Error("not a file");
    } catch {
      return void response.writeHead(404).end();
    }
    response.writeHead(200, { ...headers, "Content-Type": "application/octet-stream" });
    createReadStream(path).pipe(response);
    return;
  }
  if (pathname.startsWith("/node_modules/")) {
    const path = join(here, normalize(pathname.slice(1)));
    if (!path.startsWith(`${here}/`)) return void response.writeHead(403).end();
    try {
      if (!statSync(path).isFile()) throw new Error("not a file");
    } catch {
      return void response.writeHead(404).end();
    }
    response.writeHead(200, {
      ...headers,
      "Content-Type": types[extname(path)] ?? "application/octet-stream",
    });
    createReadStream(path).pipe(response);
    return;
  }
  response.writeHead(200, { ...headers, "Content-Type": types[".html"] }).end(main_page);
});
const main_port = await listen(main);
console.log(`Listening on http://main.bridge.localhost:${main_port}`);
