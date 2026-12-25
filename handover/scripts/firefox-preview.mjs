// The real preview in a stock Firefox: stock.mjs DEMO FIREFOX OUT.png
import puppeteer from "puppeteer-core"; import { spawn } from "node:child_process";
const [demo, exe, out] = process.argv.slice(2); const port = 7450;
const server = spawn(process.execPath, [demo + "/serve.mjs", String(port)], { stdio: ["ignore", "pipe", "inherit"] }); await new Promise((r) => server.stdout.once("data", r));
const browser = await puppeteer.launch({ browser: "firefox", executablePath: exe, headless: true, defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage(); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function find(selector, test, limit) { const end = Date.now() + limit; for (;;) { for (const f of page.frames()) { const t = await f.evaluate((s) => document.querySelector(s)?.innerText, selector).catch(() => undefined); if (t !== undefined && test(t.replaceAll("\u00a0", " "))) return f; } if (Date.now() > end) throw new Error("not shown: " + selector); await sleep(50); } }
try {
  await page.goto(`http://localhost:${port}/`); const term = await find(".xterm-rows", (t) => /project #/.test(t), 30000);
  await (await term.$(".xterm-screen")).click();
  await page.keyboard.type("printf '# Hello preview\\n\\n![p](p.svg)\\n' >t.md; echo '<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"40\"><rect width=\"40\" height=\"40\" fill=\"red\"/></svg>' >p.svg; code ."); await page.keyboard.press("Enter");
  const code = await find(".explorer-folders-view .monaco-list-row", () => true, 45000); console.log("file tree"); await sleep(1500);
  for (const row of await code.$$(".explorer-folders-view .monaco-list-row"))
    if ((await row.evaluate((r) => r.innerText)).trim() === "t.md") await row.click({ count: 2 });
  await (await code.waitForSelector(".editor-instance .view-line", { timeout: 40000 })).click(); const start = Date.now();
  await (await code.waitForSelector('.editor-actions a[aria-label*="Open Preview"], .editor-actions a[aria-label*="Preview"]', { timeout: 20000 })).click();
  const inner = await find("h1", (t) => /Hello preview/.test(t), 60000); const ms = Date.now() - start; await sleep(1000);
  console.log(await browser.version(), "preview after", ms, "ms, image", await inner.evaluate(() => document.querySelector("img")?.naturalWidth));
} catch (e) { console.log(await browser.version(), e.message); }
await page.screenshot({ path: out }); await browser.close(); server.kill(); process.exit();
