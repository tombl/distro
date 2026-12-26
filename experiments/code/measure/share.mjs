// DEMO=PATH/lowland-vscode node share.mjs firefox: how much compiled code another Node process adds, before and after the
// kernel's program cache lets go of Node. And what tiny modules cost, as V8 in the guest makes them.
import { readdirSync, readFileSync } from "node:fs";
import { open, sleep } from "./lib.mjs";
const { browser, page, run } = await open(process.argv[2]);
function code() {
  const parents = new Map(), rss = [];
  for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) try { const s = readFileSync(`/proc/${pid}/status`, "utf8"); parents.set(pid, /PPid:\s+(\d+)/.exec(s)[1]); rss.push([pid, Number(/VmRSS:\s+(\d+)/.exec(s)?.[1] ?? 0)]); } catch {}
  const mine = (p) => p === String(process.pid) || (parents.has(p) && mine(parents.get(p)));
  const [pid] = rss.filter(([p]) => mine(p)).sort((a, b) => b[1] - a[1])[0]; let n = 0;
  for (const l of readFileSync(`/proc/${pid}/maps`, "utf8").split("\n")) { const m = /^(\w+)-(\w+) ..x. 0+ 00:00 0\s*$/.exec(l); if (m) n += parseInt(m[2], 16) - parseInt(m[1], 16); }
  return Math.round(n / 2 ** 20);
}
const hits = async () => (await run("cat /sys/module/chunk/parameters/cache_hits")).match(/(\d+)\D*$/)?.[1];
const node = async () => { await run("(node -e 'setInterval(()=>{},1e9)' >/dev/null 2>&1 &)"); await sleep(6000); };
console.log("shell", code(), "MiB of code, cache hits", await hits());
for (let i = 1; i <= 4; i++) { await node(); console.log("node", i, code(), "hits", await hits()); }
// The next look at what is unused comes at most 150 s after the last program was cached.
await run("echo 1 >/sys/module/chunk/parameters/cache_idle_secs"); await sleep(155_000); await run("echo 300 >/sys/module/chunk/parameters/cache_idle_secs");
console.log("cache expired", code());
for (let i = 5; i <= 6; i++) { await node(); console.log("node", i, code(), "hits", await hits()); }
const before = code();
await page.evaluate(async () => {
  // (module (func (export "f") (param i32) (result i32) local.get 0 i32.const 1 i32.add))
  const bytes = new Uint8Array([0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,3,2,1,0,7,5,1,1,102,0,0,10,9,1,7,0,32,0,65,1,106,11]);
  window.kept = []; for (let i = 0; i < 500; i++) { const f = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.f; for (let j = 0; j < 20000; j++) f(j); kept.push(f); }
});
await sleep(3000); console.log("500 tiny modules add", code() - before, "MiB");
await browser.close(); process.exit();
