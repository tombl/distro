// node pw.mjs <engine> <mode>: drives the demo page in Playwright's browsers
import { createRequire } from "node:module";
const require = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json");
const pw = require("@playwright/test");
import { readFileSync } from "node:fs";
const [engine, mode] = process.argv.slice(2);
const b = await pw[engine].launch(engine === "firefox" ? { firefoxUserPrefs: { "javascript.options.wasm_js_promise_integration": true } } : {});
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: engine !== "firefox" });
const page = await ctx.newPage();
const errs = []; page.on("pageerror", (e) => errs.push(String(e))); page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
const open = async (port, run, wait) => { await page.goto(`http://localhost:${port}/${run ? "?run=" + encodeURIComponent(run) : ""}`); if (wait) await page.waitForFunction((w) => demo.log.includes("\n" + w), wait, { timeout: 60000 }); await page.waitForTimeout(1500); };
const js = (f) => page.evaluate(readFileSync(new URL(f, import.meta.url), "utf8"));
try {
  if (mode === "low") { await open(8090, "gputest 300", "GPUTEST DONE"); console.log((await page.evaluate(() => demo.log)).split("TRY").pop().replace(/[\s\S]*gputest 300\r\n/, "")); }
  if (mode === "fb") { await open(8090, "fbtest", "FBTEST DONE"); await page.screenshot({ path: "/home/user/workspace/repo/.amp/in/artifacts/fb0-" + engine + ".png" }); console.log("fb shot"); }
  if (mode === "bench") { await open(8090, 'tinywl -s "wlbench anim" 2>/dev/null', "BENCH READY"); console.log("anim", await js("fps.js")); await open(8090, 'tinywl -s "wlbench input" 2>/dev/null', "BENCH READY"); const l = await js("latency.js"); delete l.log; console.log("latency", l); }
  if (mode === "evtest") { await open(8090, "evtest", "EVTEST READY"); await page.mouse.move(640, 360); await page.mouse.down(); await page.mouse.up(); await page.mouse.wheel(0, 100); await page.keyboard.down("Shift"); await page.keyboard.press("KeyA"); await page.keyboard.up("Shift"); if (engine !== "firefox") await page.touchscreen.tap(320, 180); await page.waitForTimeout(500); console.log((await page.evaluate(() => demo.log)).split("EVTEST READY")[1]); }
  if (mode === "touch") { await open(8090, 'cage -- wlbench input 2>&1 | grep -v -e DMA-BUF -e scan-out -e Hz', "BENCH READY"); await page.touchscreen.tap(320, 180); await page.waitForTimeout(500); console.log((await page.evaluate(() => demo.log)).split("BENCH READY")[1]); }
  if (mode === "scanout") { for (const env of ["", "WLR_SCENE_DISABLE_DIRECT_SCANOUT=1 ", "", "WLR_SCENE_DISABLE_DIRECT_SCANOUT=1 "]) { await open(8090, `(${env}exec tinywl -s "wlbench anim" 2>/dev/null) & sleep 3; P=$(pidof tinywl); set -- $(cat /proc/$P/stat); echo CPU \${14} \${15}; sleep 10; set -- $(cat /proc/$P/stat); echo CPU \${14} \${15}; echo; echo ALL DONE`, "ALL DONE"); console.log(env || "default", (await page.evaluate(() => demo.log)).split("BENCH READY")[1].replace(/\r\n/g, " | ")); } }
  if (mode === "cage") { await open(8091, "cage -- havoc 2>/dev/null"); await page.waitForTimeout(6000); await page.mouse.click(640, 300); await page.keyboard.type("ls -l /dev/dri"); await page.keyboard.press("Enter"); await page.waitForTimeout(1000); await page.screenshot({ path: `/home/user/workspace/repo/.amp/in/artifacts/cage-${engine}.png` }); }
  if (mode === "hang") { let i = 0; for (; i < 24; i++) { const m = ["trunc", "exit", "destroy"][i % 3]; await open(8090, `tinywl -s 'wlbench anim 60 ${m}; echo CLIENT GONE; weston-simple-shm' 2>&1 | grep -v -e DMA-BUF -e scan-out -e Hz`, "BENCH READY"); await page.waitForTimeout(1500); const n = await Promise.race([page.evaluate(async () => { const n = demo.presents.length; await new Promise((r) => setTimeout(r, 500)); return demo.presents.length - n; }), new Promise((r) => setTimeout(() => r("HUNG"), 15000))]); console.log(i, m, n); if (n === "HUNG" || n === 0) break; } }
  if (mode === "term") { await open(8091); await page.waitForTimeout(6000); await page.mouse.click(640, 300); for (const c of "echo $TERM; uname -a; ls -l /dev/dri /dev/input") { const up = /[A-Z$]/.test(c); if (up) await page.keyboard.down("Shift"); await page.keyboard.press(c); if (up) await page.keyboard.up("Shift"); } await page.keyboard.press("Enter"); await page.waitForTimeout(1500); await page.screenshot({ path: `/home/user/workspace/repo/.amp/in/artifacts/havoc-${engine}.png` }); console.log("fps", await page.evaluate(() => document.querySelector("#stats").textContent)); }
} catch (e) { console.log("FAILED", String(e).slice(0, 400), await page.evaluate(() => demo?.log.slice(-1500)).catch(() => "")); }
if (errs.length) console.log("errors", errs.slice(0, 5)); await b.close();
