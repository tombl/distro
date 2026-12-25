// usage: node upgrade-test.mjs <repo> <main tree> <main assets> <merge tree> <merge assets> <out dir>
// Installs the site to disk with main's build, switches the same origin to the
// merged build, upgrades, and checks files on the disk across boots.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
const [repo, mainTree, mainAssets, mergeTree, mergeAssets, out] = process.argv.slice(2);
const browser = createRequire(`${repo}/packages/browser-tests/package.json`)("@playwright/test")[process.env.BROWSER ?? "chromium"];
const PORT = 39417, origin = `http://127.0.0.1:${PORT}`, profile = `${out}/profile`;
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const build = (assets) => readdirSync(`${assets}/site/static`)[0];
const MAIN = build(mainAssets), MERGE = readdirSync(`${mergeAssets}/site/static`).find((d) => d !== MAIN);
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
  context = await browser.launchPersistentContext(profile, { headless: true });
  page = context.pages()[0] ?? (await context.newPage());
  page.on("pageerror", (e) => { errors.push(String(e)); log("PAGE ERROR", String(e)); });
  page.on("dialog", (d) => { errors.push(d.message()); log("DIALOG", d.message()); d.dismiss().catch(() => {}); });
  context.on("response", (r) => { if (r.status() >= 400) log("  BAD RESPONSE", r.status(), r.url().replace(origin, "")); });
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
const spawnTime = async (label) => { const r = await sh("s=$(cut -d' ' -f1 /proc/uptime); i=0; while [ $i -lt 100 ]; do /bin/busybox true; i=$((i+1)); done; echo $s $(cut -d' ' -f1 /proc/uptime)"); const [a, b] = r.out.split(" "); log(`  ${label}: ${((b - a) * 10).toFixed(1)} ms per program`); };
const sum = async (f) => { const r = await sh(`sha256sum ${f}`); assert.equal(r.status, 0, r.out); return r.out.split(/\s/)[0]; };
try {
  let stop = await serve(mainTree, mainAssets);
  await open(); await page.goto(`${origin}/?webgl=0`);
  await booted("1 live, main served", MAIN, false);
  assert.equal((await sh("install-lowland", 180_000)).status, 0);
  log("  installed to disk"); await page.reload();
  await booted("1 installed, main served", MAIN, true);
  await spawnTime("old build, old service worker");
  await sh("head -c 8388608 /dev/urandom > /root/keep.bin; echo written-by-main > /root/keep.txt; sync");
  const keep = await sum("/root/keep.bin"); log(`  wrote /root/keep.bin (8 MiB) sha256 ${keep}; lowland-boot ${(await sh("apk list --installed lowland-boot")).out}`);
  await context.close(); await stop();
  log("browser closed, server switched to the merged build on the same origin");
  stop = await serve(mergeTree, mergeAssets);
  await open(); await page.goto(`${origin}/?webgl=0`);
  await booted("2 first opening, merge served", MAIN, true);
  assert.equal(await sum("/root/keep.bin"), keep);
  await sleep(5000); assert.equal((await sh("true")).status, 0); assert.equal(errors.length, 0);
  // The new service worker starts only once the old one has no pages.
  await context.close(); await open(); await page.goto(`${origin}/?webgl=0`);
  await booted("2 second opening, before upgrade", MAIN, true);
  await spawnTime("old build, new service worker");
  const idx = await sh("ls -l /var/cache/apk /etc/apk/cache 2>/dev/null; apk --allow-untrusted --simulate upgrade; echo ---; apk --allow-untrusted update; apk --allow-untrusted --simulate upgrade"); log(`  before and after apk update: ${idx.out.replaceAll("\n", " | ")}`);
  let hung = false;
  try { const up = await sh("apk --allow-untrusted upgrade", 45_000); log(`  apk upgrade (${up.status}): ${up.out.replaceAll("\n", " | ")}`); assert.equal(up.status, 0); await sh("sync"); }
  catch (e) { hung = true; log("  APK UPGRADE HUNG for 45 s; last line:", (await text()).trimEnd().split("\n").at(-1)); }
  if (!hung) { log("  caches:", await page.evaluate(async () => { const o = {}; for (const k of await caches.keys()) o[k] = (await (await caches.open(k)).keys()).length; return JSON.stringify(o); })); await sleep(45_000); log("  45 s later, still running:", (await sh("echo late > /root/late; sync; ls /boot/static")).out); }
  await page.reload();
  if (hung) {
    await ready();
    log(`  after reload: build ${loaded.build === MAIN ? "old" : "new"}, from disk ${loaded.fromDisk}, ${(await sh("apk list --installed lowland-boot; ls /boot /boot/static; ls /lib/apk/db; apk audit --system | head")).out.replaceAll("\n", " | ")}`);
    log(`  files intact: ${(await sum("/root/keep.bin")) === keep}`);
  }
  await booted("2 upgraded, merge served", MERGE, true);
  assert.equal(await sum("/root/keep.bin"), keep); assert.equal((await sh("cat /root/keep.txt")).out, "written-by-main");
  if (hung) {
    const again = await sh("apk --allow-untrusted update; apk --allow-untrusted upgrade; echo status $?; sync; apk list --installed lowland-boot; apk --allow-untrusted --simulate upgrade; ls /boot/static; ls /boot | grep apk-new", 60_000);
    log(`  upgrade again on the new build: ${again.out.replaceAll("\n", " | ")}`);
  }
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
  await page.goto(`${origin}/service-worker.js`); await sleep(1500);
  const size = await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle("root.ext4")).getFile()).size);
  const parts = [];
  for (let at = 0; at < size; at += 1 << 20) parts.push(Buffer.from(await page.evaluate(async (at) => {
    const f = await (await (await navigator.storage.getDirectory()).getFileHandle("root.ext4")).getFile();
    const b = new Uint8Array(await f.slice(at, at + (1 << 20)).arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s);
  }, at), "base64"));
  writeFileSync(`${out}/root.ext4`, Buffer.concat(parts)); writeFileSync(`${out}/sums`, `${keep} ${fresh}\n`);
  log("user agent", await page.evaluate(() => navigator.userAgent)); log(`browser ${context.browser()?.version() ?? "chromium"}; page errors: ${errors.length}`);
  await context.close(); await stop(); assert.equal(errors.length, 0); log("PASS"); process.exit(0);
} catch (e) { log("FAIL", e); try { await page.screenshot({ path: `${out}/fail.png` }); } catch {} process.exit(1); }
