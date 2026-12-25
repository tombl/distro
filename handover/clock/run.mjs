import { readFileSync } from "node:fs"; import { createServer } from "node:http"; import { createRequire } from "node:module"; import { Worker } from "node:worker_threads";
const dir = new URL(".", import.meta.url);
const mods = Object.fromEntries(["loop64", "loopf64", "shim"].map((n) => [n, [...readFileSync(new URL(n + ".wasm", dir))]]));
const src = readFileSync(new URL("bench.js", dir), "utf8").replace("export function", "function");
const node = await new Promise((ok, no) => { const w = new Worker(src + `;require("worker_threads").parentPort.postMessage(bench(${JSON.stringify(mods)}))`, { eval: true }); w.on("message", ok); w.on("error", no); });
const all = { node };
const { chromium, firefox, webkit } = createRequire(process.cwd() + "/packages/browser-tests/package.json")("@playwright/test");
const s = createServer((q, r) => { r.setHeader("cross-origin-opener-policy", "same-origin"); r.setHeader("cross-origin-embedder-policy", "require-corp"); r.setHeader("content-type", q.url === "/w.js" ? "text/javascript" : "text/html"); r.end(q.url === "/w.js" ? src + `;postMessage([crossOriginIsolated, bench(${JSON.stringify(mods)})])` : "x"); }).listen(0, "127.0.0.1");
await new Promise((r) => s.on("listening", r));
if (process.env.SKIP_NODE) delete all.node;
for (const [n, b] of Object.entries({ chromium, firefox, webkit })) {
  if (process.env.ONLY && process.env.ONLY !== n) continue;
  const br = await b.launch(); const p = await br.newPage(); await p.goto(`http://127.0.0.1:${s.address().port}/`);
  const [iso, res] = await p.evaluate(() => new Promise((ok, no) => { const w = new Worker("/w.js"); w.onmessage = (e) => ok(e.data); w.onerror = (e) => no(new Error(e.message)); }));
  if (!iso) console.log(n, "not isolated"); all[n] = res; await br.close();
}
s.close();
const e = Object.keys(all); console.log("| ns per call, median [min–max] | " + e.join(" | ") + " |");
for (const k of Object.keys(Object.values(all)[0])) console.log(`| ${k} | ` + e.map((n) => { const [m, a, z] = all[n][k]; return `${m} [${a}–${z}]`; }).join(" | ") + " |");
