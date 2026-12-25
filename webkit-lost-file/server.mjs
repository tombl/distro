// node server.mjs [port]   then open http://localhost:PORT/ in Safari
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
export const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  const [file, type] = { "/": ["index.html", "text/html"], "/sw.js": ["sw.js", "text/javascript"], "/write.js": ["write.js", "text/javascript"] }[pathname] ?? [];
  if (!file) return response.writeHead(404).end("not from the service worker");
  response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  response.end(readFileSync(new URL(file, import.meta.url)));
});
if (process.argv[1]?.endsWith("server.mjs"))
  server.listen(Number(process.argv[2] ?? 8080), "127.0.0.1", () => console.log(`http://localhost:${server.address().port}/`));
