// usage: reopen-old.mjs <checkout> <playwright-core dir> <pages> <guests>
// Opens and closes guests in one page of an older WebKit, a new browser for each page.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const [checkout, core, pages, guests] = process.argv.slice(2);
const { webkit } = createRequire(import.meta.url)(core);
const server = spawn("node", ["server.js"], { cwd: `${checkout}/packages/browser-tests`, stdio: ["ignore", "pipe", "inherit"] });
const url = await new Promise((ok) => {
  let text = "";
  server.stdout.on("data", (d) => { const m = /Listening on (http\S+)/.exec((text += d)); if (m) ok(m[1]); });
});
let good = 0;
for (let i = 1; i <= +pages; i++) {
  const browser = await webkit.launch();
  const page = await browser.newPage();
  let result, timer;
  const t = Date.now();
  try {
    await page.goto(url);
    await page.waitForFunction(() => typeof globalThis.reopenGuests === "function");
    const limit = new Promise((_, no) => { timer = setTimeout(() => no(new Error("timed out after 90 s")), 90_000); });
    await Promise.race([page.evaluate((n) => globalThis.reopenGuests(n), +guests), limit]);
    result = "ok"; good++;
  } catch (error) { result = `FAIL ${String(error.message).split("\n")[0]}`; }
  clearTimeout(timer);
  console.log(`page ${i} ${browser.version()} ${((Date.now() - t) / 1000).toFixed(1)}s ${result}`);
  await Promise.race([browser.close(), new Promise((ok) => setTimeout(ok, 5000))]);
}
console.log(`good ${good} of ${pages}`);
server.kill(); process.exit(0);
