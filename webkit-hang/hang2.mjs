// usage: node hang2.mjs <pages per version> <pages at once> [versions]
// hangtest.mjs, for two checkouts in ~/workspace/wt, with evidence saved from each hung page to /tmp/hang/.
// main: distro#698. fix: the same with linux#163 and distro#608. "healthy" as 4th argument dumps the first page of each version at guest 8.
import { createServer } from "node:http"; import { readFile, writeFile, readdir, mkdir, appendFile } from "node:fs/promises"; import { createRequire } from "node:module"; import { execFile } from "node:child_process";
const here = new URL(".", import.meta.url).pathname, [, , n, at_once, versions = "main,fix", healthy] = process.argv;
const roots = { main: "/home/user/workspace/wt/distro", fix: "/home/user/workspace/wt/distro109" };
const out = "/tmp/hang"; await mkdir(out, { recursive: true });
const pw = createRequire("/home/user/workspace/wt/distro/packages/browser-tests/package.json")("@playwright/test");
const log = (...a) => { const s = [new Date().toISOString().slice(11, 19), ...a].join(" "); console.log(s); void appendFile(`${out}/log`, s + "\n"); };
const server = createServer(async (q, r) => {
  const p = q.url; const h = { "Content-Type": p.endsWith("js") ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p === "/" ? "text/html" : "application/octet-stream", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  const [, top, ...rest] = p.split("/");
  try { const b = p === "/" ? "<!doctype html>" : await readFile(top === "x" ? here + rest.join("/") : `${roots[top]}/${rest.join("/")}`); r.writeHead(200, h).end(b); } catch { r.writeHead(404, h).end(); }
}).listen(0, "127.0.0.1"); await new Promise((f) => server.once("listening", f));
const count = Object.fromEntries(versions.split(",").map((v) => [v, {}]));
const run = (cmd, args) => new Promise((f) => execFile(cmd, args, { maxBuffer: 1 << 28, timeout: 120000 }, (e, so) => f(so || String(e))));
async function web_process(id) {
  let best, most = 0;
  for (const pid of (await readdir("/proc")).filter((x) => /^\d+$/.test(x))) try {
    if (!(await readFile(`/proc/${pid}/cmdline`, "latin1")).includes("WPEWebProcess") || !(await readFile(`/proc/${pid}/environ`, "latin1")).includes(`HANG_ID=${id}\0`)) continue;
    const t = (await readdir(`/proc/${pid}/task`)).length; if (t > most) [best, most] = [pid, t];
  } catch {}
  return best;
}
async function dump(id, page, tag) {
  const pid = await web_process(id); log(id, tag, "pid", pid);
  const within = (p) => Promise.race([p, new Promise((f) => setTimeout(f, 10000, "no answer"))]);
  await writeFile(`${out}/${id}-${tag}-workers.json`, JSON.stringify(await within(page.evaluate(() => globalThis.seenWorkers())), null, 1));
  for (const k of [1, 2]) {
    let cpu = ""; for (const t of await readdir(`/proc/${pid}/task`)) try { const s = (await readFile(`/proc/${pid}/task/${t}/stat`, "latin1")).split(") ")[1].split(" "); cpu += `${t} ${s[0]} ${s[11]} ${s[12]}\n`; } catch {}
    await writeFile(`${out}/${id}-${tag}-cpu-${k}.txt`, cpu);
    await writeFile(`${out}/${id}-${tag}-stacks-${k}.txt`, await run("gdb", ["-p", pid, "-batch", "-nx", "-ex", "set pagination off", "-ex", "info sharedlibrary", "-ex", "thread apply all bt 40"]));
    if (k === 1) await new Promise((f) => setTimeout(f, 10000));
  }
}
let serial = 0; const kept = {}, sampled = {};
async function one(v) {
  const id = `${v}-${++serial}`;
  const browser = await pw.webkit.launch({ env: { ...process.env, HANG_ID: id } }); const page = await browser.newPage(); let last = "", crashed; const crash = new Promise((f) => (crashed = f)); page.on("crash", () => crashed("CRASHED")); let seen = performance.now(); const t = performance.now(); let sample;
  page.on("console", (m) => { last = m.text(); seen = performance.now(); if (healthy && !sampled[v] && last === "guest 8 booted") { sampled[v] = 1; sample = dump(id, page, "healthy"); } });
  const close = () => Promise.race([browser.close(), new Promise((f) => setTimeout(f, 5000))]);
  // Playwright's WebKit sometimes never loads even this blank page. Nothing of ours has run then, so try again.
  try { await page.goto(`http://127.0.0.1:${server.address().port}/`, { timeout: 15000 }); } catch { log("blank page did not load, again"); queue.unshift(v); await close(); return; }
  const work = page.evaluate(async (root) => {
    const all = [], t0 = performance.now(), ms = () => Math.round(performance.now() - t0), Real = globalThis.Worker;
    globalThis.Worker = class extends Real {
      constructor(url, o) { super(url, o); const w = (this.rec = { n: all.length, name: o?.name, made: ms(), sent: 0, got: 0 }); all.push(w); super.addEventListener("message", (e) => { w.got++; w.lastGot = ms(); w.lastGotWhat = e.data?.type ?? e.data?.method ?? typeof e.data; }); super.addEventListener("error", (e) => { w.error = String(e.message); }); }
      postMessage(m, x) { this.rec.sent++; this.rec.lastSent = ms(); this.rec.lastSentWhat = m?.type ?? m?.method ?? typeof m; return super.postMessage(m, x); }
      terminate() { this.rec.terminated = ms(); return super.terminate(); }
    };
    globalThis.seenWorkers = () => ({ now: ms(), workers: all.slice(-150) });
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
  count[v][r] = (count[v][r] ?? 0) + 1; log(id, r, r === "ok" ? "" : "at " + last, Math.round((performance.now() - t) / 1000) + " s", JSON.stringify(count));
  await sample;
  if (r === "HUNG") {
    log(id, "page answers:", await Promise.race([page.evaluate(() => 1 + 1), new Promise((f) => setTimeout(f, 5000, "no"))]));
    await dump(id, page, "hung").catch((e) => log(id, "dump failed", String(e)));
    log(id, "still stuck after the dump:", performance.now() - seen > 60000);
    if (!kept[v]) { kept[v] = 1; log(id, "KEPT for inspection"); return; }
  }
  await close();
}
const queue = Array.from({ length: Number(n) }, () => versions.split(",")).flat();
await Promise.all(Array.from({ length: Number(at_once) }, async () => { while (queue.length) await one(queue.shift()).catch((e) => log("runner error", String(e).split("\n")[0])); }));
log("END", JSON.stringify(count)); if (Object.keys(kept).length) setInterval(() => {}, 1e6); else process.exit();
