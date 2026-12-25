// Serves the bundle: PORT=5900 node serve.mjs DIRECTORY
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";
const root = process.argv[2] ?? "public";
const types = {
  ".js": "text/javascript",
  ".html": "text/html; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
};
const small = new Map();
createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  const file = join(root, path === "/" ? "index.html" : path);
  const stat = path.includes("..") ? undefined : statSync(file, { throwIfNoEntry: false });
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Amp-Review-Widget": "off",
    // As low.land sends for its versioned files.
    "Cache-Control": path.startsWith("/_app/") ? "public, max-age=31556952, immutable" : "no-cache",
  };
  if (!stat?.isFile())
    return response.writeHead(404, { ...headers, "Cache-Control": "no-store" }).end("Not found");
  headers["Content-Type"] = types[extname(file)] ?? "application/octet-stream";
  headers.ETag = `"${stat.mtimeMs}-${stat.size}"`;
  if (request.headers["if-none-match"]?.replace("W/", "") === headers.ETag)
    return response.writeHead(304, headers).end();
  // The image is compressed inside already.
  if (extname(file) !== ".erofs" && /\bgzip\b/.test(request.headers["accept-encoding"] ?? "")) {
    if (!small.has(headers.ETag + path)) small.set(headers.ETag + path, gzipSync(readFileSync(file)));
    headers["Content-Encoding"] = "gzip";
    const body = small.get(headers.ETag + path);
    return response.writeHead(200, { ...headers, "Content-Length": body.length }).end(body);
  }
  response.writeHead(200, { ...headers, "Content-Length": stat.size });
  if (request.method === "HEAD") return response.end();
  createReadStream(file).on("error", () => response.destroy()).pipe(response);
}).listen(Number(process.env.PORT ?? 5900), "0.0.0.0");
