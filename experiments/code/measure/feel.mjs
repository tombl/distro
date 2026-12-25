// What someone at the keyboard notices, in ms:
//   DEMO=PATH/lowland-vscode node feel.mjs chromium|firefox [SETUP]
// SETUP is a command for the guest's shell before `code .`.
import { readFileSync } from "node:fs";
import { open, sleep, tree } from "./lib.mjs";
const [engine = "chromium", setup] = process.argv.slice(2);
const { browser, page, frame, focus, run, put } = await open(engine);
const result = {};
const since = (start) => Math.round(performance.now() - start);
await put("/tmp/check.cjs", readFileSync(new URL("check.cjs", import.meta.url), "utf8"));
if (setup) await run(setup);

await focus();
await page.keyboard.insertText("code .");
let start = performance.now();
await page.keyboard.press("Enter");
const code = await frame(tree);
result["code . to file tree"] = since(start);
await sleep(3000);

const count = () =>
  code.evaluate(() => Number(/Errors: (\d+)/.exec(document.getElementById("status.problems")?.ariaLabel ?? "")?.[1] ?? 0));
/** The time until VS Code shows one more error than before. */
async function mistake(name) {
  const before = await count();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\nconst ${name}: number = "x"`);
  const start = performance.now();
  await page.keyboard.type(";");
  while ((await count()) <= before) {
    if (since(start) > 60_000) throw new Error("no new error shown");
    await sleep(10);
  }
  return since(start);
}
const median = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
async function mistakes(name) {
  const times = [];
  for (let i = 0; i < 3; i++) times.push(await mistake(name + i));
  return median(times);
}

await code.locator(tree).first().click();
await page.keyboard.press("Control+p");
await code.locator(".quick-input-widget input").first().waitFor();
await page.keyboard.type("main.ts");
await code.locator(".quick-input-list .monaco-list-row").first().waitFor();
await sleep(1000);
start = performance.now();
await page.keyboard.press("Enter");
await code.locator(".editor-instance .view-line span span").first().waitFor();
// Its symbols come from the TypeScript server that only parses, if there is one.
await page.keyboard.press("Control+Shift+o");
await code.locator(".quick-input-list .monaco-list-row .codicon[class*=symbol-]").first().waitFor({ timeout: 60_000 });
result["open a file to its symbols"] = since(start);
await page.keyboard.press("Escape");
await code.locator(".editor-instance .view-line").first().click();
await mistake("first");
result["open a file to its first error"] = since(start);
result["a new error"] = await mistakes("quiet");

// The same while a program uses all of one CPU, as a build does.
await focus();
await page.keyboard.insertText("node /tmp/check.cjs /usr/lib/code/extensions/node_modules/typescript/lib/typescript.js 99 >/dev/null & sleep 2; echo started");
await page.keyboard.press("Enter");
await sleep(4000);
await code.locator(".editor-instance .view-line").first().click();
result["a new error, with a build running"] = await mistakes("busy");
await run("kill %1; true");
// A search through VS Code's own 90 extensions, on every CPU.
const rg = "/usr/lib/code/node_modules/@vscode/ripgrep-universal/bin/linux-wasm32/rg";
const search = await run(`for i in 1 2 3 4; do ( time ${rg} -c function /usr/lib/code/extensions >/dev/null ) 2>&1 | grep real; done`);
const searches = [...search.matchAll(/real(\d+)m([\d.]+)s/g)].map(([, m, s]) => Math.round((m * 60 + Number(s)) * 1000));
result["search 90 extensions"] = median(searches.slice(1));
console.log(JSON.stringify(result));
await browser.close();
process.exit();
