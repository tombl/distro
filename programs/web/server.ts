import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { extname } from "node:path";
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
createServer(async (req, res) => {
  let path = new URL(req.url!, "http://x").pathname; if (path === "/") path = "/index.html";
  const file = path.startsWith("/node_modules/") ? `..${path}` : `.${path}`;
  try { const body = await readFile(new URL(file, import.meta.url)); res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }).end(body); }
  catch { res.writeHead(404).end(); }
}).listen(8765, "127.0.0.1", () => console.log("listening"));
