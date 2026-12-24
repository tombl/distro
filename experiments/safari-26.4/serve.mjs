// node serve.mjs [port]: serves public/ on localhost with the headers that SharedArrayBuffer needs,
// and writes what the page reports to results.txt. It needs Node and nothing else.
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const port = Number(process.argv[2] ?? 5180);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm" };
createServer(async (request, response) => {
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cache-Control": "no-store",
  };
  if (request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { done, now, report } = JSON.parse(body);
    const text = `${done ? "FINISHED" : "RUNNING"} ${new Date().toISOString()}\n${now}\n\n${report}\n`;
    await writeFile(join(import.meta.dirname, "results.txt"), text);
    console.log(done ? text : now);
    return response.writeHead(204, headers).end();
  }
  try {
    let path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    if (path.endsWith("/")) path += "index.html";
    const body = await readFile(join(import.meta.dirname, "public", path));
    if (path === "/fresh.html") for (const name of Object.keys(headers)) if (name.startsWith("Cross")) delete headers[name];
    // WebKit can drop an isolated page whose reply comes within a few milliseconds, and then loads it for ever.
    if (path.endsWith(".html")) await new Promise((resolve) => setTimeout(resolve, 50));
    response.writeHead(200, { ...headers, "Content-Type": types[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch {
    response.writeHead(404, headers).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`Open http://localhost:${port}/?run=1`));
