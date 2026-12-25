// usage: node nolocks.mjs <engine>: kills a loop in a page and workers that may not use web locks
import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module";
const root = "/home/user/workspace/repo", here = new URL(".", import.meta.url).pathname;
const pw = createRequire(root + "/packages/browser-tests/package.json")("@playwright/test");
const deny = "if (globalThis.navigator?.locks) navigator.locks.request = () => Promise.reject(new DOMException('denied', 'SecurityError'));\n";
const server = createServer(async (q, r) => {
  const p = q.url; const h = { "Content-Type": p.endsWith("js") ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p === "/" ? "text/html" : "application/octet-stream", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  try { let b = p === "/" ? "<!doctype html>" : await readFile(p.startsWith("/lowland/") ? `${root}/packages${p}` : here + p.slice(3)); if (p.endsWith("/platform.js")) b = deny + b; r.writeHead(200, h).end(b); } catch { r.writeHead(404, h).end(); }
}).listen(0, "127.0.0.1"); await new Promise((f) => server.once("listening", f));
const browser = await pw[process.argv[2]].launch(); const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/`);
console.log(process.argv[2], await page.evaluate(async () => {
  const { bootMachine, blockDevice } = await import("/lowland/dist/machine/index.js"); const { guestAgent } = await import("/lowland/dist/guest/index.js"); const { disk } = await import("/x/scenarios.mjs");
  const erofs = new Uint8Array(await (await fetch("/x/img-erofs")).arrayBuffer()); const guest = guestAgent(); const machine = await bootMachine({ cpus: 2, plugins: [guest, disk(blockDevice, erofs)] });
  machine.closed.catch(() => {});
  const run = (s) => guest.run(["sh", "-c", s]).then((x) => new TextDecoder().decode(x.stdout).trim(), String);
  const a = await run("busy & sleep 0.5; kill -9 $!; wait $!; echo status $?"); await new Promise((f) => setTimeout(f, 500)); return [a, await run("echo still up")];
})); process.exit();
