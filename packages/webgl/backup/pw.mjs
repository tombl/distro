// node pw.mjs firefox|webkit JS [seconds] [screenshot] [query]
import { createRequire } from "node:module";
const require = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json");
const pw = createRequire(require.resolve("@playwright/test"))("playwright");
const [name, code, seconds = "20", shot, query = ""] = process.argv.slice(2);
const browser = await pw[name].launch(name === "firefox" ? { headless: !process.env.DISPLAY, firefoxUserPrefs: { "webgl.force-enabled": true, "webgl.disabled": false, "webgl.forbid-software": false, "gfx.webrender.software": true } } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("pageerror", e.message));
page.on("console", (m) => { if (m.type() !== "debug") console.log("console", m.text().slice(0, 300)); });
await page.goto("http://localhost:8090/?" + query);
await page.waitForFunction(() => globalThis.ready === true, null, { timeout: 40000 }).catch((e) => console.log(e.message));
await Promise.race([page.evaluate(`(async()=>{${code}})()`).catch((e) => console.log("ERR", e.message)), new Promise((r) => setTimeout(r, seconds * 1000))]);
if (shot) await page.screenshot({ path: shot });
console.log(await page.evaluate(() => document.querySelector("#log").textContent));
await browser.close();
