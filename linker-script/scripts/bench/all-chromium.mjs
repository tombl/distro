import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module";
import { med, report } from "./stats.mjs"; const here = new URL(".", import.meta.url).pathname;
const { chromium } = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json")("@playwright/test");
const types = { js: "text/javascript", wasm: "application/wasm", html: "text/html" };
const s = createServer(async (q, r) => { const p = new URL(q.url, "http://x").pathname; const h = { "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin", "Cache-Control": "no-store" };
  try { const b = p === "/" ? "<!doctype html>" : await readFile(p === "/page.js" ? here + "page.js" : "/tmp/bench" + p); r.writeHead(200, { ...h, "Content-Type": types[p === "/" ? "html" : p.split(".").pop()] ?? "application/octet-stream" }).end(b); } catch { r.writeHead(404, h).end(); } });
await new Promise((r) => s.listen(0, "127.0.0.1", r)); const url = `http://127.0.0.1:${s.address().port}/`;
const V = ["base", "merge", "lds"], res = Object.fromEntries(V.map((v) => [v, { boot: [], getppid: [], pipe64: [], switch: [] }]));
const go = async (v, bootOnly) => { const b = await chromium.launch(); try { const p = await b.newPage(); await p.goto(url); return await p.evaluate(async ([v, bootOnly]) => { const { run } = await import("/page.js"); return run(await import(`/site/${v}/dist/machine/index.js`), new Uint8Array(await (await fetch("/bench.cpio")).arrayBuffer()), { bootOnly }); }, [v, bootOnly]); } finally { await b.close(); } };
for (let i = 0; i < Number(process.argv[2] ?? 6); i++) for (let j = 0; j < 3; j++) { const v = V[(i + j) % 3], r = await go(v, false); if (r.tail) console.log(v, r.tail);
  res[v].boot.push(r.boot); for (const k of ["getppid", "pipe64", "switch"]) if (r.out[k]) res[v][k].push(med(r.out[k])); }
for (let i = 0; i < Number(process.argv[3] ?? 12); i++) for (let j = 0; j < 3; j++) { const v = V[(i + j) % 3]; res[v].boot.push((await go(v, true)).boot); }
report("Chromium (boot ms, others ns)", res); s.close();
