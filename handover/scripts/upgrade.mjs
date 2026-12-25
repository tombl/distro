// upgrade.mjs PROFILE URL SHOT CMD...: like npm.mjs, in a browser profile that stays; ends with `code .`
import { createRequire } from "node:module";
const { default: playwright } = await import(createRequire("/home/user/workspace/wt-node/packages/browser-tests/package.json").resolve("@playwright/test"));
const [profile, url, shot, ...commands] = process.argv.slice(2); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const c = await playwright.chromium.launchPersistentContext(profile, { executablePath: process.env.CHROME, chromiumSandbox: true, viewport: { width: 1400, height: 850 } }); const page = c.pages()[0];
const find = async (sel, test) => { const end = Date.now() + 40000; for (;;) { for (const f of page.frames()) { const t = await f.locator(sel).first().innerText({ timeout: 200 }).catch(() => undefined); if (t !== undefined && test(t.replaceAll(" ", " "))) return f; } if (Date.now() > end) throw new Error("timeout " + sel); await sleep(30); } };
try { const s = performance.now(); await page.goto(url, { waitUntil: "commit" }); const f = await find(".xterm-rows", (t) => /project #/.test(t)); console.log("prompt", ((performance.now() - s) / 1000).toFixed(2), "s, isolated", await page.evaluate(() => crossOriginIsolated));
  await f.locator(".xterm-screen").first().click(); for (const x of commands) { await page.keyboard.type(x); await page.keyboard.press("Enter"); await sleep(4000); }
  console.log((await f.locator(".xterm-rows").first().innerText()).replaceAll(" ", " ").split("\n").filter((l) => l.trim()).join("\n"));
  const t = performance.now(); await page.keyboard.type("code ."); await page.keyboard.press("Enter"); await find(".explorer-folders-view .monaco-list-row", () => true); console.log("file tree", ((performance.now() - t) / 1000).toFixed(2), "s"); await sleep(3000);
} catch (e) { console.log(String(e)); } await page.screenshot({ path: shot }); await c.close();
