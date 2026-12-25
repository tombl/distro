// node link.mjs: opens the demo through its portal, types, then switches windows with Alt+F1
import { createRequire } from "node:module";
const pw = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json")("@playwright/test");
const b = await pw.chromium.launch(); const page = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); const dir = "/home/user/workspace/repo/.amp/in/artifacts/";
page.on("pageerror", (e) => console.log("pageerror", String(e)));
const t = Date.now(); await page.goto("[link removed]"); console.log("isolated", await page.evaluate(() => crossOriginIsolated));
await page.waitForFunction(() => demo.presents.length > 0, null, { timeout: 40000 }); console.log("first picture after", Date.now() - t, "ms");
await page.waitForTimeout(4000); await page.mouse.click(640, 300);
await page.keyboard.type("uname -a"); await page.keyboard.press("Enter"); await page.waitForTimeout(2500); await page.screenshot({ path: dir + "demo-terminal.png" });
await page.keyboard.down("Alt"); await page.keyboard.press("F1"); await page.keyboard.up("Alt"); await page.waitForTimeout(1500); await page.screenshot({ path: dir + "demo-switched.png" }); console.log(await page.textContent("#stats"));
await b.close();
