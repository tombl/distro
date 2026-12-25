// run.mjs rounds kernel... : alternating boots in Node and Chromium; one JSON line per boot in /tmp/b/boot.jsonl
import { appendFileSync, createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http"; import { spawn, execFile } from "node:child_process"; import { promisify } from "node:util"; import { fileURLToPath } from "node:url"; import { extname } from "node:path";
const [rounds, ...kernels] = process.argv.slice(2); const here = fileURLToPath(new URL(".", import.meta.url));
const chrome = process.env.CHROME; let got;
const server = createServer((q, r) => {
  const h = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "no-store" };
  const p = new URL(q.url, "http://x").pathname;
  if (q.method === "POST") { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { r.writeHead(204, h).end(); got?.(b); }); return; }
  if (p.startsWith("/run/")) { r.writeHead(200, { ...h, "Content-Type": "text/html" }).end(`<script type="module">import { measure } from "/measure.js";
    let v; try { const lib = await import("/m/${p.slice(5)}/dist/machine/index.js"); v = await measure(lib, new Uint8Array(await (await fetch("/boot.cpio")).arrayBuffer())); } catch (e) { v = { error: String(e?.stack ?? e) }; }
    await fetch("/result", { method: "POST", body: JSON.stringify(v) });</script>`); return; }
  const f = p === "/boot.cpio" ? "/tmp/b/boot.cpio" : p === "/measure.js" ? here + "measure.js" : p.startsWith("/m/") && !p.includes("..") ? "/tmp/b" + p : null;
  try { statSync(f); } catch { r.writeHead(404, h).end(); return; }
  r.writeHead(200, { ...h, "Content-Type": { ".wasm": "application/wasm", ".js": "text/javascript" }[extname(f)] ?? "application/octet-stream" }); createReadStream(f).pipe(r);
}).listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
const engines = {
  node: async (k) => JSON.parse((await promisify(execFile)(process.execPath, [here + "node.mjs", `/tmp/b/m/${k}`], { timeout: 90000 })).stdout),
  chromium: async (k) => { const dir = mkdtempSync("/tmp/chr-"); const res = new Promise((r, j) => { got = r; setTimeout(() => j(new Error("chromium timeout")), 90000).unref(); });
    const c = spawn(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", `--user-data-dir=${dir}`, `http://127.0.0.1:${server.address().port}/run/${k}`], { stdio: "ignore" });
    try { return JSON.parse(await res); } finally { c.kill("SIGKILL"); await new Promise((r) => c.once("exit", r)); await new Promise((r) => setTimeout(r, 300)); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } },
};
for (let i = 0; i < +rounds; i++) for (const e of (process.env.ENGINES ?? "node,chromium").split(",")) {
  const order = kernels.map((_, j) => kernels[(i + j) % kernels.length]);
  for (const k of order) { let v; try { v = await engines[e](k); } catch (x) { v = { error: String(x).slice(0, 800) }; } appendFileSync("/tmp/b/boot.jsonl", JSON.stringify({ i, engine: e, kernel: k, ...v }) + "\n"); if (v.error) console.log(k, e, v.error); }
}
server.close(); console.log("finished");
