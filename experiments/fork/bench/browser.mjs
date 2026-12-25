// node browser.mjs ENGINE CPIO WORKLOAD ITERS CPUS [CPIO...]: each image in a fresh browser; WORKLOAD "-" runs a run.sh image to GUEST-EXIT
import { spawn } from "node:child_process"; import { openSync, writeSync, readSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"; import { createRequire } from "node:module";
const [engine, w, iters, cpus, ...cpios] = process.argv.slice(2), B = "/var/tmp/2026-12-22-fork/bench", S = "/var/tmp/2026-12-22-mmu-spawn", P = `${S}/builds/p425`;
Object.assign(process.env, { PLAYWRIGHT_BROWSERS_PATH: "/nix/store/njyg4nr7cy7g3b1g1a5yw422wn53s8l8-playwright-browsers", PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: "ubuntu-24.04", PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS: "true", WEBKIT_DISABLE_DMABUF_RENDERER: "1" });
const E = createRequire(`${S}/pw/package.json`)("playwright-core")[engine]; const D = mkdtempSync("/tmp/fb-"), routes = D + "/r.json";
writeFileSync(routes, JSON.stringify({ "/web/": `${B}/web`, "/cpio/": `${B}/cpio`, "/lw/kernel/": P, "/lw/bytes/": `${P}/node_modules/@lowland/bytes` }));
const srv = spawn(process.execPath, [`${S}/harness/browser/server.mjs`, routes], { stdio: ["ignore", "pipe", "inherit"] }); const base = await new Promise((r) => srv.stdout.on("data", (d) => { const m = /Listening on (\S+)/.exec(d); if (m) r(m[1]); }));
const C = process.env.CTL && openSync(process.env.CTL + "/ctl", "w"), A = process.env.CTL && openSync(process.env.CTL + "/ack", "r");
for (const cpio of cpios) { let r; const ctx = await E.launchPersistentContext(mkdtempSync(D + "/p"), { headless: true, args: engine === "chromium" ? ["--js-flags=--experimental-wasm-jspi"] : [] });
  try { const p = await ctx.newPage(); if (process.env.CTL) await p.exposeFunction("mark", (n, on) => { if (n > iters / 2) { writeSync(C, on ? "enable\n" : "disable\n"); readSync(A, Buffer.alloc(16)); } }); await p.goto(`${base}/web/p.html?cpio=${cpio}&w=${w}&iters=${iters}&cpus=${cpus}`); await p.waitForFunction(() => window.__r, null, { timeout: 120000, polling: 200 }); r = await p.evaluate(() => window.__r); } catch (e) { r = { ok: false, log: String(e).slice(0, 500) }; }
  await ctx.close().catch(() => {}); console.log(JSON.stringify({ engine, w, cpio, cpus, ...r })); }
srv.kill(); rmSync(D, { recursive: true, force: true }); process.exit(0);
