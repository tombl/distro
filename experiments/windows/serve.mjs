// SPDX-License-Identifier: MIT
// Local harness. Each port has its own origin, including its own service worker.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = process.argv[2] ?? "result";
const hostRoot = process.env.SITE ?? join(root, "host");
const relayRoot = process.env.SITE
  ? fileURLToPath(new URL("../../apps/bridge-site/public", import.meta.url))
  : join(root, "relay");
const port = Number(process.env.PORT ?? 5590);
const addresses = (process.env.LISTEN ?? "127.0.0.1").split(",");
const base = process.env.ORIGINS?.split(",");
const types = {
  ".js": "text/javascript",
  ".html": "text/html; charset=utf-8",
  ".wasm": "application/wasm",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

// Keep every relay same-site, including in browsers that partition workers
// for *.localhost. The OS allocates the extra loopback ports.
const extra = [];
function originList(host) {
  if (base?.some((url) => new URL(url).host === host)) return base;
  const name = host.split(":")[0];
  if (!["localhost", "127.0.0.1"].includes(name)) return;
  return [port, port + 1, port + 2, ...extra].map(number => `http://${name}:${number}`);
}

statSync(join(hostRoot, "index.html"));
for (const address of addresses) {
  const loopback = address === "127.0.0.1";
  const count = 3 + (loopback ? 8 : 0);
  for (let offset = 0; offset < count; offset++) {
    const relay = offset !== 0;
    const server = createServer(async (request, response) => {
      // WebKit can cancel an isolated page for good if the reply comes within a few milliseconds.
      // apps/site/src/scripts/service-worker.ts explains the wait.
      if (request.headers["sec-fetch-dest"] === "document") await sleep(20);
      const host = request.headers.host ?? "";
      const origins = originList(host);
      const shared = offset === 1 && base?.slice(3).some(url => new URL(url).host === host);
      if (!origins?.[offset] || (!shared && host !== new URL(origins[offset]).host))
        return response.writeHead(400).end();
      if (!["GET", "HEAD"].includes(request.method)) return response.writeHead(405).end();
      const headers = {
        "Cache-Control": "no-store",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": relay ? "cross-origin" : "same-origin",
        "Content-Security-Policy": relay ? "frame-ancestors " + origins[0] : "frame-ancestors 'none'",
      };
      const path = request.url.split("?")[0];
      if (path === "/origins.json" && !relay) {
        response.writeHead(200, { ...headers, "Content-Type": "application/json" });
        return response.end(JSON.stringify({ origins: { 8080: origins[1], 8081: origins[2] }, dynamic: origins.slice(3) }));
      }
      if (!/^\/[a-zA-Z0-9@._/-]*$/.test(path) || path.includes(".."))
        return response.writeHead(400).end();
      if (!relay && (path.startsWith("/assets/") || /^\/rootfs-[a-f0-9]+\.erofs$/.test(path)))
        headers["Cache-Control"] = "public, max-age=31536000, immutable";
      const file = join(relay ? relayRoot : hostRoot, path === "/" ? "index.html" : path);
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return response.writeHead(404, headers).end("Not found");
      response.writeHead(200, {
        ...headers,
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
        "Content-Length": stat.size,
      });
      if (request.method === "HEAD") return response.end();
      createReadStream(file).on("error", () => response.destroy()).pipe(response);
    });
    await new Promise(resolve => server.listen(offset < 3 ? port + offset : 0, address, resolve));
    if (offset >= 3) extra.push(server.address().port);
  }
}
