// Serves the demo on this machine only: node serve.mjs [port]
// The page is on that port, and what runs in the guest on the ten after it. An
// origin of its own for each guest port is what Firefox needs, see bundle.mjs.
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
const ports = Array.from({ length: 11 }, (_, offset) => port + offset);

function handler(guest) {
  return (request, response) => {
    const [name, own] = (request.headers.host ?? "").split(":");
    // Only this machine's own names, so that no other site can point here.
    if (!["localhost", "127.0.0.1"].includes(name) || Number(own ?? 80) !== ports[guest])
      return response.writeHead(400).end();
    const origins = ports.map((number) => `http://${name}:${number}`);
    const headers = {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": guest ? "cross-origin" : "same-origin",
      "Content-Security-Policy": `frame-ancestors ${guest ? origins[0] : "'none'"}`,
      "Cache-Control": "no-cache",
    };
    const path = request.url.split("?")[0];
    // A pane shows VS Code's webviews, such as the Markdown preview.
    if (guest && /^\/\w+-\w+\/static\/out\/vs\/workbench\/contrib\/webview\/browser\/pre\//.test(path))
      headers["Content-Security-Policy"] = `frame-ancestors ${origins.join(" ")}`;
    if (path === "/ports.json" && !guest) {
      const [, first, second, ...dynamic] = origins;
      response.writeHead(200, { ...headers, "Content-Type": types[".json"] });
      return response.end(JSON.stringify({ origins: { 8080: first, 8081: second }, dynamic }));
    }
    const file = `${root}/${guest ? "relay" : "host"}${path === "/" ? "/index.html" : path}`;
    const stat = /^\/[\w@./-]*$/.test(path) && !path.includes("..") && statSync(file, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return response.writeHead(404, headers).end("Not found");
    headers["Content-Type"] = types[extname(file)] ?? "application/octet-stream";
    headers["Content-Length"] = stat.size;
    // Files under _app/HASH/ never change, so the browser may keep them.
    if (path.startsWith("/_app/")) headers["Cache-Control"] = "public, max-age=31556952, immutable";
    response.writeHead(200, headers);
    if (request.method === "HEAD") return response.end();
    createReadStream(file)
      .on("error", () => response.destroy())
      .pipe(response);
  };
}

for (const [guest, number] of ports.entries()) {
  const server = createServer(handler(guest));
  await new Promise((resolve) => {
    server.on("error", (error) => {
      if (error.code !== "EADDRINUSE") throw error;
      console.error(`Port ${number} is in use. This needs ports ${port} to ${ports.at(-1)}: node serve.mjs PORT`);
      process.exit(1);
    });
    server.listen(number, "localhost", resolve);
  });
}
console.log(`http://localhost:${port}/`);
