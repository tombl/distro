// Does Markdown preview show a file? DEMO=PATH/lowland-vscode node preview.mjs chromium|firefox OUT.png
import { open, sleep, tree } from "./lib.mjs";
const [engine = "chromium", shot] = process.argv.slice(2);
const { browser, page, frame, focus, errors } = await open(engine);
const requests = [];
page.on("response", (r) => /\/pre\/|vscode-resource/.test(r.url()) && requests.push(`${r.status()} ${r.fromServiceWorker() ? "worker " : ""}${r.url().slice(0, 150)}`));
await focus();
await page.keyboard.insertText("printf '# Hello preview\\n\\n![p](p.svg)\\n\\n**bold**\\n' >t.md; echo '<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"40\"><rect width=\"40\" height=\"40\" fill=\"red\"/></svg>' >p.svg; code .");
await page.keyboard.press("Enter");
const code = await frame(tree);
await sleep(1000);
await code.locator(tree).first().click();
await page.keyboard.press("Control+p");
await code.locator(".quick-input-widget input").first().waitFor();
await page.keyboard.type("t.md");
await code.locator(".quick-input-list .monaco-list-row", { hasText: "t.md" }).first().waitFor();
await page.keyboard.press("Enter");
await code.locator(".tabs-container .tab.active", { hasText: "t.md" }).waitFor();
await code.locator(".editor-instance .view-line").first().click();
const start = Date.now();
await page.keyboard.press("Control+Shift+v");
try {
  const inner = await frame("h1#hello-preview, h1", (text) => /Hello preview/.test(text), { limit: 25_000 });
  await sleep(1500);
  console.log(engine, "preview shown after", Date.now() - start - 1500, "ms; image width", await inner.evaluate(() => document.querySelector("img")?.naturalWidth));
} catch (error) {
  console.log(engine, "no preview:", error.message);
}
console.log([...new Set(requests)].join("\n"));
console.log([...new Set(errors)].slice(0, 6).join("\n"));
if (shot) await page.screenshot({ path: shot });
await browser.close();
process.exit();
