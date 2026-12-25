// usage: node webkit-after.mjs <engine> <kills>: after killing loops, start many programs and watch how long the page is unresponsive
import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module";
const root = "/home/user/workspace/repo", here = new URL(".", import.meta.url).pathname, [, , engine, kills] = process.argv;
const pw = createRequire(root + "/packages/browser-tests/package.json")("@playwright/test");
const server = createServer(async (q, r) => {
  const p = q.url; const h = { "Content-Type": p.endsWith("js") ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p === "/" ? "text/html" : "application/octet-stream", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  try { const b = p === "/" ? "<!doctype html>" : await readFile(p.startsWith("/lowland/") ? `${root}/packages${p}` : here + p.slice(3)); r.writeHead(200, h).end(b); } catch { r.writeHead(404, h).end(); }
}).listen(0, "127.0.0.1"); await new Promise((f) => server.once("listening", f));
const browser = await pw[engine].launch(); const page = await browser.newPage(); page.on("crash", () => { console.log("PAGE CRASHED"); process.exit(1); });
page.on("console", (m) => console.log(m.text())); await page.goto(`http://127.0.0.1:${server.address().port}/`);
setTimeout(() => { console.log(engine, kills, "kills: HUNG after 110 s"); process.exit(1); }, 110000);
console.log(engine, kills, "kills:", await page.evaluate(async (kills) => {
  const { bootMachine, blockDevice } = await import("/lowland/dist/machine/index.js"); const { guestAgent } = await import("/lowland/dist/guest/index.js"); const { disk } = await import("/x/scenarios.mjs");
  const erofs = new Uint8Array(await (await fetch("/x/img-erofs")).arrayBuffer()); const guest = guestAgent(); await bootMachine({ cpus: 2, plugins: [guest, disk(blockDevice, erofs)] });
  const run = async (s) => new TextDecoder().decode((await guest.run(["sh", "-c", s])).stdout).trim();
  for (let i = 0; i < kills; i++) await run("busy & sleep 0.3; kill -9 $!; wait $!");
  let last = performance.now(), gap = 0; const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 5);
  const t = performance.now(), took = [];
  for (let i = 0; i < 6; i++) { const a = performance.now(); await run("i=0; while [ $i -lt 50 ]; do /bin/busybox true; i=$((i+1)); done"); took.push(Math.round(performance.now() - a)); }
  clearInterval(timer);
  return `300 programs in ${Math.round(performance.now() - t)} ms (each 50: ${took.join(", ")}), longest time the page did not respond ${Math.round(gap)} ms`;
}, Number(kills)));
process.exit();
