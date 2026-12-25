// usage: node hangtest.mjs <pages per version> <pages at once>: WebKit, main (~/workspace/main) and this change (repo) side by side.
// Each page opens and closes 12 guests. Each guest computes (so interrupt workers appear), sleeps idle, and starts programs.
import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module";
const here = new URL(".", import.meta.url).pathname, [, , n, at_once, versions = "main,repo"] = process.argv;
const pw = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json")("@playwright/test");
const server = createServer(async (q, r) => {
  const p = q.url; const h = { "Content-Type": p.endsWith("js") ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p === "/" ? "text/html" : "application/octet-stream", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  try { const b = p === "/" ? "<!doctype html>" : await readFile(p.startsWith("/x/") ? here + p.slice(3) : "/home/user/workspace" + p); r.writeHead(200, h).end(b); } catch { r.writeHead(404, h).end(); }
}).listen(0, "127.0.0.1"); await new Promise((f) => server.once("listening", f));
const count = Object.fromEntries(versions.split(",").map((v) => [v, {}]));
async function one(v) {
  const browser = await pw.webkit.launch(); const page = await browser.newPage(); let last = "", crashed; const crash = new Promise((f) => (crashed = f)); page.on("crash", () => crashed("CRASHED")); let seen = performance.now(); page.on("console", (m) => { last = m.text(); seen = performance.now(); }); const t = performance.now();
  // Playwright's WebKit sometimes never loads even this blank page. Nothing of ours has run then, so try again.
  try { await page.goto(`http://127.0.0.1:${server.address().port}/`, { timeout: 15000 }); } catch { console.log("blank page did not load, again"); queue.unshift(v); await Promise.race([browser.close(), new Promise((f) => setTimeout(f, 5000))]); return; }
  const work = page.evaluate(async (root) => {
    const { bootMachine, blockDevice } = await import(`/${root}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`/${root}/packages/lowland/dist/guest/index.js`); const { disk } = await import("/x/scenarios.mjs");
    const erofs = new Uint8Array(await (await fetch("/x/img-erofs")).arrayBuffer());
    for (let g = 1; g <= 12; g++) {
      console.log("guest " + g); const guest = guestAgent(); const machine = await bootMachine({ cpus: 4, plugins: [guest, disk(blockDevice, erofs)] }); console.log("guest " + g + " booted");
      const x = await guest.run(["sh", "-c", "busy count 300000000 >/dev/null & for i in 1 2 3 4 5 6; do /bin/busybox true; done; wait; sleep 0.5; for i in 1 2 3 4; do /bin/busybox true; done; echo fine"]);
      if (!new TextDecoder().decode(x.stdout).includes("fine")) throw new Error("bad output");
      console.log("guest " + g + " ran"); machine.close(); await machine.closed;
    }
    return "ok";
  }, v).catch((e) => "ERROR " + String(e).split("\n")[0]);
  const r = await Promise.race([work, crash, new Promise((f) => { const i = setInterval(() => { if (performance.now() - seen > 50000) { clearInterval(i); f("HUNG"); } }, 1000); work.then(() => clearInterval(i)); })]);
  count[v][r] = (count[v][r] ?? 0) + 1; console.log(v, r, r === "ok" ? "" : "at " + last, Math.round((performance.now() - t) / 1000) + " s", JSON.stringify(count));
  if (r === "HUNG") {
    console.log("page answers:", await Promise.race([page.evaluate(() => 1 + 1), new Promise((f) => setTimeout(f, 5000, "no"))]));
    console.log("KEPT for inspection"); return;
  }
  await Promise.race([browser.close(), new Promise((f) => setTimeout(f, 5000))]);
}
const queue = Array.from({ length: Number(n) }, () => versions.split(",")).flat();
await Promise.all(Array.from({ length: Number(at_once) }, async () => { while (queue.length) await one(queue.shift()); }));
console.log("END", JSON.stringify(count)); if (Object.values(count).some((c) => c.HUNG)) setInterval(() => {}, 1e6); else process.exit();
