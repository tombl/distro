// Boots a VM test disk in a browser, as distro/build-support/vm-test/run-test.ts does in Node.
// . browser/env; $NODE run.mjs chromium|firefox|webkit CPUS TIMEOUT_S DISK.img
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { extname, join, normalize } from "node:path";

const [engine, cpus, seconds, disk] = process.argv.slice(2);
const { LOWLAND, INITRAMFS, RUNNER, PLAYWRIGHT_DRIVER } = process.env;
const playwright = createRequire(import.meta.url)(PLAYWRIGHT_DRIVER);
const types = { ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html", ".json": "application/json" };
const page_html = `<!doctype html><meta charset=utf-8><script type=importmap>{"imports":{
"lowland/devices":"/lowland/dist/devices/index.js","lowland/machine":"/lowland/dist/machine/index.js"}}</script>
<script type=module src=/page.js></script>`;

const server = createServer((request, response) => {
  const path = normalize(new URL(request.url, "http://x").pathname);
  const headers = { "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin", "Cache-Control": "no-store" };
  const send = (type, body) => response.writeHead(200, { ...headers, "Content-Type": type }).end(body);
  if (path === "/") return setTimeout(() => send("text/html", page_html), 20); // see browser-tests/server.ts
  if (path === "/page.js") return send("text/javascript", readFileSync(new URL("page.js", import.meta.url)));
  if (path === "/protocol.js") return send("text/javascript", stripTypeScriptTypes(readFileSync(join(RUNNER, "protocol.ts"), "utf8")));
  const file = path === "/disk" ? disk : path === "/initramfs" ? INITRAMFS : path.startsWith("/lowland/") ? join(LOWLAND, path.slice(9)) : undefined;
  let size;
  try { size = statSync(file).size; } catch { return response.writeHead(404, headers).end(); }
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");
  const start = range ? +range[1] : 0, end = range ? Math.min(+range[2], size - 1) : size - 1;
  response.writeHead(range ? 206 : 200, { ...headers, "Content-Type": types[extname(file)] ?? "application/octet-stream", "Content-Length": end - start + 1, ...(range && { "Content-Range": `bytes ${start}-${end}/${size}` }) });
  if (request.method === "HEAD") return response.end();
  createReadStream(file, { start, end }).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const browser = await playwright[engine].launch();
console.log(`${engine} ${browser.version()}`);
const page = await browser.newPage();
page.on("console", (message) => process.stdout.write(message.text() + "\n"));
page.on("pageerror", (error) => console.log(`[page error] ${error.stack ?? error}`));
const died = new Promise((_, reject) => {
  page.on("crash", () => reject(new Error("the page crashed")));
  page.on("close", () => reject(new Error("the page closed")));
});
died.catch(() => {});
const started = Date.now();
let result;
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.run);
  result = await Promise.race([died, page.evaluate((options) => window.run(options), { cpus: +cpus, seconds: +seconds, capacity: statSync(disk).size })]);
} catch (error) {
  result = { outcome: "error", reason: String(error) };
}
console.log(`RESULT ${engine} ${result.outcome} ${((Date.now() - started) / 1000).toFixed(1)}s ${result.reason ?? ""}`);
await browser.close();
server.close();
process.exit(result.outcome === "pass" ? 0 : 1);
