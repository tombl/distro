// Serves the demo on this machine only: node serve.mjs [port]
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.argv[2] ?? 5900);
const root = fileURLToPath(new URL("public", import.meta.url));
const types = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
};
// The browser asks for these again each time, so that a newer copy can take over.
const fresh = new Set(["/index.html", "/_bridge_sw.js"]);

const server = createServer((request, response) => {
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  let path;
  try {
    path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  } catch {
    return response.writeHead(400, headers).end("Bad request");
  }
  if (path === "/") path = "/index.html";
  const file = root + path;
  const stat = /\.\.|\\|\0/.test(path) ? undefined : statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return response.writeHead(404, headers).end("Not found");
  headers["Content-Type"] = types[extname(file)] ?? "application/octet-stream";
  headers["Cache-Control"] = fresh.has(path) ? "no-cache" : "public, max-age=31536000, immutable";
  headers["Content-Length"] = stat.size;
  response.writeHead(200, headers);
  if (request.method === "HEAD") return response.end();
  createReadStream(file)
    .on("error", () => response.destroy())
    .pipe(response);
});
server.on("error", (error) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use: node serve.mjs PORT` : error);
  process.exit(1);
});
server.listen(port, "localhost", () => console.log(`http://localhost:${port}/`));
