// usage: node pybrowser.mjs <engine> <runs>: the Python row only, main and this change alternating, a new page for each run
import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module";
const pw = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json")("@playwright/test"); const here = new URL(".", import.meta.url).pathname;
const server = createServer(async (q, r) => {
  const p = q.url; const h = { "Content-Type": /js$/.test(p) ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p.startsWith("/page") ? "text/html" : "application/octet-stream", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  try { const b = p.startsWith("/page") ? "<!doctype html>" : await readFile(p.startsWith("/x/") ? here + p.slice(3) : "/home/user/workspace" + p); r.writeHead(200, h).end(b); } catch { r.writeHead(404, h).end(); }
}).listen(0, "127.0.0.1"); await new Promise((f) => server.once("listening", f));
const PY = `
import time,json,re
a=time.perf_counter()
d={str(i):[i]*5 for i in range(60000)}; s=json.dumps(d); assert json.loads(s)==d; re.sub(r"[0-9]+", lambda m: m[0][::-1], s)
print("%.0f"%((time.perf_counter()-a)*1000))`;
const med = (a) => { a = [...a].sort((x, y) => x - y); return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2; };
const runs = { main: [], repo: [] };
const n = Number(process.argv[3] ?? 20);
for (let i = 0; i < n; i++) for (const v of i % 2 ? ["repo", "main"] : ["main", "repo"]) {
  const browser = await pw[process.argv[2]].launch(); const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/page`);
  runs[v].push(await page.evaluate(async ({ root, PY }) => {
    const { bootMachine, blockDevice } = await import(`/${root}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`/${root}/packages/lowland/dist/guest/index.js`); const { disk } = await import("/x/scenarios.mjs");
    const erofs = new Uint8Array(await (await fetch("/x/img-erofs")).arrayBuffer());
    const guest = guestAgent(); await bootMachine({ cpus: 2, plugins: [guest, disk(blockDevice, erofs)] });
    const out = [];
    for (let i = 0; i < 4; i++) { const t = performance.now(); const x = await guest.run(["python3", "-c", PY]); const total = performance.now() - t; const work = Number(new TextDecoder().decode(x.stdout)); if (!(work > 0)) throw new Error("no time"); out.push([total, work]); }
    return out;
  }, { root: v, PY }));
  await browser.close();
}
for (const [label, pick] of [["first run, whole command", (r) => r[0][0]], ["runs 2-4, whole command", (r) => med(r.slice(1).map((x) => x[0]))], ["first run, workload", (r) => r[0][1]], ["runs 2-4, workload", (r) => med(r.slice(1).map((x) => x[1]))]])
  console.log(label.padEnd(26), ["main", "repo"].map((v) => { const a = runs[v].map(pick).sort((x, y) => x - y); return `${v} median ${med(a).toFixed(0)} middle half ${a[a.length >> 2].toFixed(0)}-${a[(a.length * 3) >> 2].toFixed(0)} all ${a[0].toFixed(0)}-${a.at(-1).toFixed(0)} n=${a.length}`; }).join(" | "));
process.exit();
