// usage: node upgrade-test.mjs <repo> <main tree> <main assets> <merge tree> <merge assets> <out dir>
// Installs the site to disk with main's build, switches the same origin to the
// merged build, upgrades, and checks files on the disk across boots.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
const [repo, mainTree, mainAssets, mergeTree, mergeAssets, out] = process.argv.slice(2);
const { chromium } = createRequire(`${repo}/packages/browser-tests/package.json`)("@playwright/test");
const PORT = 39417, origin = `http://127.0.0.1:${PORT}`, profile = `${out}/profile`;
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const build = (assets) => readdirSync(`${assets}/site/static`)[0];
const MAIN = build(mainAssets), MERGE = build(mergeAssets);
assert.notEqual(MAIN, MERGE);
const start = Date.now();
const log = (...a) => console.log(`[${((Date.now() - start) / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const patch = `data:text/javascript,import net from "node:net"; const l = net.Server.prototype.listen; net.Server.prototype.listen = function (p, ...r) { return l.call(this, p || ${PORT}, ...r) }`;
async function serve(tree, assets) {
  const child = spawn("node", ["--import", patch, `${tree}/packages/browser-tests/server.js`, "--site"], { env: { ...process.env, LOWLAND_TEST_ASSETS: assets }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok, no) => { child.stdout.on("data", (d) => String(d).includes(origin) && ok()); child.on("exit", (c) => no(new Error(`server exit ${c}`))); });
  process.on("exit", () => child.kill());
  return () => new Promise((ok) => { child.removeAllListeners("exit"); child.on("exit", ok); child.kill(); });
}
let context, page, errors = [], loaded;
async function open() {
  context = await chromium.launchPersistentContext(profile, { headless: true });
  await context.addInitScript(() => {
    const pending = (window.__pending = new Map()); let id = 0; window.__calls = 0; window.__slow = [];
    const wrap = (proto, name) => { const f = proto?.[name]; if (typeof f !== "function") return; proto[name] = function (...a) {
      const r = f.apply(this, a); if (!r?.then) return r; const k = ++id, t = performance.now(); window.__calls++;
      pending.set(k, `${proto.constructor.name}.${name}(${typeof a[0] === "string" ? a[0] : typeof a[0]}) on ${this.name ?? ""}`);
      const done = () => { const ms = performance.now() - t; if (ms > 500) window.__slow.push(`${pending.get(k)} ${ms | 0}ms`); pending.delete(k); }; r.then(done, done); return r; }; };
    for (const n of ["getDirectoryHandle", "getFileHandle", "removeEntry"]) wrap(FileSystemDirectoryHandle.prototype, n);
    for (const n of ["getFile", "createWritable"]) wrap(FileSystemFileHandle.prototype, n);
    for (const n of ["write", "truncate", "seek"]) wrap(FileSystemWritableFileStream.prototype, n);
    wrap(WritableStream.prototype, "close"); wrap(Blob.prototype, "arrayBuffer");
    const P = Worker.prototype.postMessage;
    window.__workers = []; const W = Worker; window.Worker = class extends W { constructor(u, o) { super(u, o); if (String(u).includes("opfs-disk")) { const w = { out: 0, in: 0, last: [] }; window.__workers.push(w);
      this.addEventListener("message", (e) => { w.in++; w.last.push(`< ${JSON.stringify(e.data, (k, v) => v instanceof WebAssembly.Memory || v instanceof SharedArrayBuffer ? "mem" : typeof v === "bigint" ? String(v) : ArrayBuffer.isView(v) ? "bytes" + v.length : v)?.slice(0, 200)}`); w.last = w.last.slice(-12); });
      this.postMessage = (...a) => { w.out++; w.last.push(`> ${JSON.stringify(a[0], (k, v) => v instanceof WebAssembly.Memory || v instanceof SharedArrayBuffer ? "mem" : typeof v === "bigint" ? String(v) : v)?.slice(0, 200)}`); w.last = w.last.slice(-12); return P.apply(this, a); }; } } };
  });
  page = context.pages()[0] ?? (await context.newPage());
  page.on("pageerror", (e) => { errors.push(String(e)); });
  page.on("dialog", (d) => { errors.push(d.message()); d.dismiss().catch(() => {}); });
  context.on("response", (r) => { if (r.status() >= 400) log("BAD RESPONSE", r.status(), r.request().resourceType(), r.url(), "sw=" + r.fromServiceWorker()); });
  page.on("console", (m) => { if (m.type() !== "debug") log("CONSOLE", m.type(), m.text().slice(0, 300)); });
  page.on("response", (r) => { const m = r.url().match(/static\/([^/]+)\/dist\/machine\/index\.js/); if (m) loaded = { build: m[1], fromDisk: r.fromServiceWorker(), status: r.status() }; });
  await page.route("https://assets.low.land/apk/**", async (route) => {
    const u = new URL(route.request().url());
    await route.fulfill({ response: await page.request.get(origin + u.pathname + u.search) });
  });
}
const text = () => page.evaluate(() => { const b = window.terminal.buffer.active; let t = ""; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (i > 0 && !l.isWrapped) t += "\n"; t += l.translateToString(true); } return t; });
async function until(re, ms) {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const t = await text().catch(() => ""); const m = t.match(re); if (m) return m;
    if (Date.now() > end) throw new Error(`no ${re}; terminal ends with:\n${t.slice(-2500)}`);
  }
}
async function type(cmd) { const i = page.locator(".xterm-helper-textarea"); await i.pressSequentially(cmd); await i.press("Enter"); }
let n = 0;
/** Runs a guest command; returns its output and exit status. */
async function sh(cmd, ms = 60_000) {
  const id = `m${++n}x`;
  await type(`printf '%s\\n' b-${id}; ${cmd}; printf '\\ne-%s-%s\\n' ${id} $?`);
  const m = await until(new RegExp(`^b-${id}\\n([\\s\\S]*?)\\ne-${id}-(\\d+)$`, "m"), ms);
  return { out: m[1].trim(), status: Number(m[2]) };
}
async function ready() {
  for (let i = 0; ; i++) { const id = `r${++n}r`; try { await type(`printf 'ready-%s\\n' ${id}`); await until(new RegExp(`^ready-${id}$`, "m"), 3000); break; } catch (e) { if (i > 15) throw e; } }
  assert.equal((await sh("until grep -q ' /boot virtiofs ' /proc/mounts; do sleep 1; done")).status, 0);
}
async function booted(label, want, disk) {
  await ready();
  const root = (await sh("grep ' / ' /proc/mounts")).out;
  log(`${label}: build ${loaded.build === MAIN ? "main" : loaded.build === MERGE ? "merge" : loaded.build}, page files from ${loaded.fromDisk ? "disk (/boot)" : "server"}, root: ${root}`);
  assert.equal(loaded.build, want, label); assert.equal(loaded.fromDisk, disk);
  assert.match(root, disk ? / \/ ext4 rw/ : / \/ overlay /);
  if (disk) { const d = await sh("dmesg | grep -iE 'ext4|vda|I/O error|corrupt|panic|BUG|WARN'"); log(`  dmesg: ${d.out.replaceAll("\n", " | ")}`); assert.doesNotMatch(d.out, /EXT4-fs (error|warning)|I\/O error|corrupt|panic|BUG|WARN/i); }
}
const sum = async (f) => { const r = await sh(`sha256sum ${f}`); assert.equal(r.status, 0, r.out); return r.out.split(/\s/)[0]; };
try {
  let stop = await serve(mainTree, mainAssets);
  await open(); await page.goto(`${origin}/?webgl=0`);
  await booted("1 live, main served", MAIN, false);
  assert.equal((await sh("install-lowland", 180_000)).status, 0);
  log("  installed to disk"); await page.reload();
  await booted("1 installed, main served", MAIN, true);
  await sh("head -c 8388608 /dev/urandom > /root/keep.bin; echo written-by-main > /root/keep.txt; sync");
  const keep = await sum("/root/keep.bin"); log(`  wrote /root/keep.bin (8 MiB) sha256 ${keep}; lowland-boot ${(await sh("apk list --installed lowland-boot")).out}`);
  await context.close(); await stop();
  log("browser closed, server switched to the merged build on the same origin");
  stop = await serve(mergeTree, mergeAssets);
  await open(); await page.goto(`${origin}/?webgl=0`);
  await booted("2 before upgrade, merge served", MAIN, true);
  assert.equal(await sum("/root/keep.bin"), keep);
  const idx = await sh("ls -l /var/cache/apk /etc/apk/cache 2>/dev/null; apk --allow-untrusted --simulate upgrade; echo ---; apk --allow-untrusted update; apk --allow-untrusted --simulate upgrade"); log(`  before and after apk update: ${idx.out.replaceAll("\n", " | ")}`);
  const state = async (label) => log(label, JSON.stringify(await page.evaluate(() => ({ calls: window.__calls, pending: [...window.__pending.values()], slow: window.__slow, workers: window.__workers })), null, 1));
  await sh("(apk --allow-untrusted upgrade; echo apk-done $? $(cut -d' ' -f1 /proc/uptime)) > /tmp/apk.log 2>&1 & true");
  await sh("echo 1 > /proc/sys/kernel/sysrq; echo 8 > /proc/sys/kernel/printk");
  const probe = "for p in /proc/[0-9]*; do n=; st=; while read -r k v; do case $k in Name:) n=$v;; State:) st=$v;; esac; done < $p/status; case $st in S*|I*) ;; *) read -r w < $p/wchan; echo $p $n $st $w;; esac; done; while read -r l; do echo $l; done < /tmp/apk.log; while read -r k v; do case $k in Dirty:|Writeback:) echo $k $v;; esac; done < /proc/meminfo; while read -r k a b c d r; do case $k in cpu*) echo $k $a $c $d $r;; esac; done < /proc/stat";
  for (let i = 0; i < 5; i++) { await sleep(6000); let r; try { r = await sh(probe, 12_000); log(`probe ${i}: ${r.out.replaceAll("\n", " | ")}`); } catch { log(`probe ${i} STUCK`); } await state("host"); if (!r) break; }
  for (const k of ["w", "l"]) { await type(`echo ${k} > /proc/sysrq-trigger`); await sleep(3000); }
  log("terminal:", (await text()).slice(-9000)); process.exit(0);
  log("3 file from main is intact on the merged build");
  await sh("head -c 4194304 /dev/urandom > /root/new.bin; echo written-by-merge >> /root/keep.txt; sync");
  const fresh = await sum("/root/new.bin"); log(`  wrote /root/new.bin (4 MiB) sha256 ${fresh}, appended to keep.txt`);
  await page.reload();
  await booted("4 after reload", MERGE, true);
  assert.equal(await sum("/root/keep.bin"), keep); assert.equal(await sum("/root/new.bin"), fresh);
  assert.equal((await sh("cat /root/keep.txt")).out, "written-by-main\nwritten-by-merge");
  log("4 old file, new file and the append all survive the reload");
  await sh("sync"); await page.screenshot({ path: `${out}/final.png` });
  // Take the disk out of the browser for fsck; ?live=1 pages come from the server.
  await page.goto(`${origin}/rootfs.erofs.json?live=1`); await sleep(1500);
  const size = await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle("root.ext4")).getFile()).size);
  const parts = [];
  for (let at = 0; at < size; at += 1 << 20) parts.push(Buffer.from(await page.evaluate(async (at) => {
    const f = await (await (await navigator.storage.getDirectory()).getFileHandle("root.ext4")).getFile();
    const b = new Uint8Array(await f.slice(at, at + (1 << 20)).arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s);
  }, at), "base64"));
  writeFileSync(`${out}/root.ext4`, Buffer.concat(parts)); writeFileSync(`${out}/sums`, `${keep} ${fresh}\n`);
  log(`browser ${context.browser()?.version() ?? "chromium"}; page errors: ${errors.length}`);
  await context.close(); await stop(); assert.equal(errors.length, 0); log("PASS"); process.exit(0);
} catch (e) { log("FAIL", e); try { await page.screenshot({ path: `${out}/fail.png` }); } catch {} process.exit(1); }
