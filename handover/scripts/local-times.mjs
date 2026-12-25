// local-times.mjs URL SHOT: page load to shell prompt, then `code .` to file tree. In Chromium with its
// sandbox on, as people run it. Also when each part of the page load finished.
import { createRequire } from "node:module";
const { default: playwright } = await import(
  createRequire("/home/user/workspace/wt-node/packages/browser-tests/package.json").resolve("@playwright/test"));
const [url, shot] = process.argv.slice(2);
const browser = await playwright.chromium.launch({ executablePath: process.env.CHROME, chromiumSandbox: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
const wait = async (selector, test, limit = 120_000) => {
  const end = performance.now() + limit;
  for (;;) {
    for (const frame of page.frames()) {
      const text = await frame.locator(selector).first().innerText({ timeout: 200 }).catch(() => undefined);
      if (text !== undefined && test(text.replaceAll(" ", " "))) return frame;
    }
    if (performance.now() > end) throw new Error("timed out: " + selector);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const start = performance.now();
const at = () => ((performance.now() - start) / 1000).toFixed(2) + " s";
page.on("requestfinished", (r) => /erofs|vmlinux/.test(r.url()) && console.log(at(), "downloaded", r.url().split("/").pop()));
await page.goto(url, { waitUntil: "commit" });
try {
  const terminal = await wait(".xterm-rows", (t) => /project #/.test(t));
  console.log(at(), "shell prompt; crossOriginIsolated", await page.evaluate(() => crossOriginIsolated));
  const box = await terminal.locator(".xterm-screen").first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.type("code .");
  const typed = performance.now();
  await page.keyboard.press("Enter");
  await wait(".explorer-folders-view .monaco-list-row", () => true);
  console.log(((performance.now() - typed) / 1000).toFixed(2) + " s", "from `code .` to file tree");
  await new Promise((r) => setTimeout(r, 4000));
} catch (error) { console.log(String(error)); }
await page.screenshot({ path: shot });
await browser.close();
