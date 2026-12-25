// usage: node bench-browser.mjs <engine> [runs]: alternates main and this change, a new page for each run
import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module"; import { summary } from "./benchlib.mjs";
const pw = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json")("@playwright/test"); const here = new URL(".", import.meta.url).pathname;
const server = createServer(async (q, r) => {
  const p = q.url; const h = { "Content-Type": /js$/.test(p) ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p.startsWith("/page") ? "text/html" : "application/octet-stream", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  try { const b = p.startsWith("/page") ? "<!doctype html>" : await readFile(p.startsWith("/x/") ? here + p.slice(3) : "/home/user/workspace" + p); await new Promise((f) => setTimeout(f, 20)); r.writeHead(200, h).end(b); } catch { r.writeHead(404, h).end(); }
}).listen(0, "127.0.0.1"); await new Promise((f) => server.once("listening", f));
const runs = { main: [], new: [] };
for (let i = 0; i < Number(process.argv[3] ?? 5); i++) for (const v of i % 2 ? ["new", "main"] : ["main", "new"]) {
  const browser = await pw[process.argv[2]].launch(); const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/page`);
  runs[v].push(await page.evaluate(async (root) => {
    const { bootMachine, blockDevice } = await import(`/${root}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`/${root}/packages/lowland/dist/guest/index.js`); const { bench } = await import("/x/benchlib.mjs");
    const erofs = new Uint8Array(await (await fetch("/x/img-erofs")).arrayBuffer());
    const m = await bootMachine({ cpus: 1, plugins: [] }); m.close(); await m.closed; // warm: kernel fetched and compiled
    return bench({ bootMachine, blockDevice, guestAgent, erofs });
  }, v === "main" ? "main" : "repo"));
  await browser.close();
}
summary(runs); process.exit();
