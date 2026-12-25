#!/usr/bin/env node
// `node server.js <initramfs.cpio> [lowland package]` serves the demo on $PORT.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const image = resolve(process.argv[2] ?? "gui.cpio");
const lowland = resolve(process.argv[3] ?? join(here, "../../packages/lowland"));
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
};

const server = createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
  const file =
    path === "/gui.cpio"
      ? image
      : path.startsWith("/lowland/")
        ? join(lowland, path.slice("/lowland".length))
        : join(here, path === "/" ? "index.html" : path);
  let size;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) throw new Error("not a file");
    size = stat.size;
  } catch {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Content-Length": size,
    "Cache-Control": "no-cache",
    // The guest's CPUs share memory, which needs a cross-origin isolated page.
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Opener-Policy": "same-origin",
  });
  createReadStream(file).pipe(response);
});
server.listen(Number(process.env.PORT ?? 8080), "127.0.0.1", () => {
  console.log(`Listening on http://localhost:${server.address().port}`);
});
