// node keys.mjs <engine>: types in the demo at three speeds and takes pictures until the screen settles
import { createRequire } from "node:module";
const pw = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json")("@playwright/test");
const e = process.argv[2]; const b = await pw[e].launch(); const page = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const dir = "/home/user/workspace/repo/.amp/in/orb-backup/shots/"; await (await import("node:fs/promises")).mkdir(dir, { recursive: true });
const t0 = Date.now(); await page.goto("http://localhost:8091/");
await page.waitForFunction(() => demo.presents.length > 0, null, { timeout: 40000 }); console.log("first picture", Date.now() - t0, "ms");
await page.waitForTimeout(6000); await page.mouse.click(640, 300);
const idle = async (what) => { let n = -1, quiet = 0; const t = Date.now(); while (quiet < 4 && Date.now() - t < 12000) { const m = await page.evaluate(() => demo.presents.length); quiet = m === n ? quiet + 1 : 0; n = m; await page.waitForTimeout(250); } await page.screenshot({ path: `${dir}${e}-${what}.png` }); console.log(what, "waited", Date.now() - t, "ms, frames", n); };
for (const [what, delay] of [["slow", 120], ["normal", 50], ["fast", 0]]) { const t = Date.now(); for (const c of `echo ${what} abcdefghijklmnopqrstuvwxyz 0123456789`) { await page.keyboard.press(c === " " ? "Space" : c); if (delay) await page.waitForTimeout(delay); } await page.keyboard.press("Enter"); console.log(what, "typed in", Date.now() - t); await idle(what); }
await b.close();
