// ls-requests.mjs URL SHOT: what the server is asked for, per `ls`, after a warm load; then `code .`
import { createRequire } from "node:module";
const { default: playwright } = await import(createRequire("/home/user/workspace/wt-node/packages/browser-tests/package.json").resolve("@playwright/test"));
const [url, shot] = process.argv.slice(2);
const browser = await playwright.chromium.launch({ executablePath: process.env.CHROME, chromiumSandbox: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const cdp = await browser.newBrowserCDPSession();
const seen = [];
// Workers are targets of their own, so attach to every one.
cdp.on("Target.attachedToTarget", () => {});
page.on("response", async (r) => { if (/worker\.js|erofs|vmlinux/.test(r.url())) seen.push([r.url().split("/").pop(), r.status(), r.fromServiceWorker() ? "sw" : "", (await r.request().sizes().catch(() => ({}))).responseHeadersSize]); });
const find = async (sel, test) => { const end = Date.now() + 60000; for (;;) { for (const f of page.frames()) { const t = await f.locator(sel).first().innerText({ timeout: 200 }).catch(() => undefined); if (t !== undefined && test(t.replaceAll(" ", " "))) return f; } if (Date.now() > end) throw new Error("timeout " + sel); await new Promise((r) => setTimeout(r, 20)); } };
for (const load of ["cold", "warm"]) {
  seen.length = 0; const s = performance.now();
  await page.goto(url, { waitUntil: "commit" });
  const f = await find(".xterm-rows", (t) => /project #/.test(t));
  console.log(load, "load to prompt", ((performance.now() - s) / 1000).toFixed(2), "s");
  if (load === "cold") continue;
  await f.locator(".xterm-screen").first().click();
  for (let i = 0; i < 3; i++) { await page.keyboard.type(`time ls`); await page.keyboard.press("Enter"); await new Promise((r) => setTimeout(r, 1500)); }
  console.log((await f.locator(".xterm-rows").first().innerText()).replaceAll(" ", " ").split("\n").filter((l) => /real/.test(l)).join(" | "));
  await page.keyboard.type("code ."); await page.keyboard.press("Enter");
  await find(".explorer-folders-view .monaco-list-row", () => true); console.log("file tree shown");
  await new Promise((r) => setTimeout(r, 3000));
}
await page.screenshot({ path: shot }); await browser.close();
