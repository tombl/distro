// node serve.mjs [port]: SharedArrayBuffer needs these two headers.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const port = Number(process.argv[2] ?? 5181);
createServer((request, response) => setTimeout(() => {
  response.writeHead(200, { "Content-Type": "text/html", "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" });
  response.end(readFileSync(new URL("index.html", import.meta.url)));
}, 50)).listen(port, "127.0.0.1", () => console.log(`Open http://localhost:${port}/`));
