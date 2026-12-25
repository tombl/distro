// Serves this directory's build. Shared memory needs the two isolation headers.
//   node serve.js [directory] [port]
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";

const [directory = import.meta.dirname, port = process.env.PORT ?? 8000] = process.argv.slice(2);
const types = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
};

createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://host").pathname));
  const file = join(directory, path === "/" ? "index.html" : path);
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Content-Length": stat.size,
    // Every guest process starts a worker, which loads these scripts again.
    "Cache-Control": path.startsWith("/lowland/") ? "max-age=3600" : "no-cache",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Opener-Policy": "same-origin",
  });
  createReadStream(file).pipe(response);
}).listen(Number(port), () => console.log(`http://localhost:${port}`));
