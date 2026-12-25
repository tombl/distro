// usage: node leftover.mjs <engine>: host cores and memory a killed loop still uses, sampled over time
import { execSync } from "node:child_process";
process.argv[3] = "none"; // browser.mjs is not used here
import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module";
const engine = process.argv[2], root = "/home/user/workspace/repo";
const pw = createRequire(root + "/packages/browser-tests/package.json")("@playwright/test");
const here = new URL(".", import.meta.url).pathname;
const server = createServer(async (q, r) => {
  const p = q.url; const h = { "Content-Type": p.endsWith("js") ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p === "/" ? "text/html" : "application/octet-stream", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  try { const b = p === "/" ? "<!doctype html>" : await readFile(p.startsWith("/lowland/") ? `${root}/packages${p}` : here + p.slice(3)); r.writeHead(200, h).end(b); } catch { r.writeHead(404, h).end(); }
}).listen(0, "127.0.0.1");
await new Promise((f) => server.once("listening", f));
const browser = await pw[engine].launch();
const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/`);
const sleep = (ms) => new Promise((f) => setTimeout(f, ms));
function usage() { // jiffies and rss of this process's descendants
  const rows = execSync("ps -eo pid=,ppid=,rss=", { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const mine = new Set([process.pid]); for (let i = 0; i < 8; i++) for (const [p, pp] of rows) if (mine.has(pp)) mine.add(p);
  mine.delete(process.pid); let ticks = 0, rss = 0;
  for (const [p, , m] of rows) if (mine.has(p)) try { const s = execSync(`cat /proc/${p}/stat`, { encoding: "utf8", stdio: "pipe" }).split(") ")[1].split(" "); ticks += +s[11] + +s[12]; rss += m; } catch {}
  return { ticks, rss };
}
async function sample(label) { const a = usage(), t = performance.now(); await sleep(3000); const b = usage(); console.log(`${label.padEnd(34)} ${((b.ticks - a.ticks) * 10 / (performance.now() - t)).toFixed(2)} cores  ${(b.rss / 1024).toFixed(0)} MB`); }
await page.evaluate(async () => {
  const { bootMachine, blockDevice } = await import("/lowland/dist/machine/index.js"); const { guestAgent } = await import("/lowland/dist/guest/index.js"); const { disk } = await import("/x/scenarios.mjs");
  const erofs = new Uint8Array(await (await fetch("/x/img-erofs")).arrayBuffer());
  globalThis.guest = guestAgent(); globalThis.machine = await bootMachine({ cpus: 2, plugins: [guest, disk(blockDevice, erofs)] });
  globalThis.sh = async (s) => new TextDecoder().decode((await guest.run(["sh", "-c", s])).stdout);
});
await sleep(2000); await sample("idle guest");
for (const n of [1, 2]) { console.log((await page.evaluate(() => sh("busy & sleep 0.5; kill -9 $!; wait $!; echo status $?; pidof busy | wc -w"))).trim().replace("\n", ", busy processes left: ")); await sleep(3000); await sample(`3 s after killing loop ${n}`); }
await page.evaluate(async () => { machine.close(); await machine.closed; }); await sleep(3000); await sample("machine closed");
await page.close(); await sleep(3000); await sample("page closed");
await browser.close(); process.exit();
