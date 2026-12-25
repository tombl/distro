// Times VS Code in a page, or in a pane of the workspace, wherever it runs:
//   [COMMAND='cd project; code .'] node experiments/code/measure.mjs ENGINE URL
// The project is packages/lowland, with Git.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { default: playwright } = await import(
  createRequire(new URL("../../packages/browser-tests/package.json", import.meta.url)).resolve(
    "@playwright/test",
  )
);
const [engine, url] = process.argv.slice(2);
const browser = await playwright[engine].launch(
  process.env.CHROME && engine === "chromium" ? { executablePath: process.env.CHROME } : {},
);
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(30_000);
const results = {};
// WebKit says it runs on macOS.
const mod = engine === "webkit" ? "Meta" : "Control";

async function time(name, work, timeout = 120_000) {
  const started = performance.now();
  const wait = await work();
  try {
    await wait({ timeout });
    results[name] = Math.round(performance.now() - started);
  } catch (error) {
    results[name] = `failed: ${String(error.message).split("\n")[0]}`;
  }
  console.error(name, results[name]);
}
const shown = (locator) => (options) => locator.waitFor({ state: "visible", ...options });
async function pick(text) {
  await page.keyboard.press(`${mod}+P`);
  await code.locator(".quick-input-widget input").first().waitFor();
  await page.keyboard.type(text);
  await code.locator(".quick-input-list .monaco-list-row").first().waitFor();
}

// The browser's processes, with shared pages counted once. A guest's memory is
// the page's.
function memory(pid = String(process.pid), parents = null) {
  if (!parents) {
    parents = new Map();
    for (const id of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
      try {
        const parent = readFileSync(`/proc/${id}/stat`, "utf8").split(") ").at(-1).split(" ")[1];
        parents.set(parent, [...(parents.get(parent) ?? []), id]);
      } catch {}
  }
  let total = 0;
  for (const child of parents.get(pid) ?? []) {
    try {
      total += Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${child}/smaps_rollup`, "utf8"))[1]);
    } catch {}
    total += memory(child, parents) * 1024;
  }
  return Math.round(total / 1024);
}

// Playwright's own click never returns in WebKit here.
async function click(locator) {
  const box = await locator.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

let terminal;
let code = page.mainFrame();
const fail = async (error) => {
  console.error(error);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT }).catch(() => {});
  console.log(JSON.stringify(results, null, 2));
  process.exit(1);
};
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
page.on("pageerror", (error) => console.error("page:", String(error).slice(0, 200)));
// With COMMAND, URL is the workspace, and its Terminal runs that first.
if (process.env.COMMAND) {
  await page.goto(url);
  const deadline = performance.now() + 60_000;
  while (!terminal) {
    if (performance.now() > deadline) throw new Error("no terminal");
    for (const frame of page.frames())
      if (await frame.locator(".xterm-rows, .xterm-screen").count().catch(() => 0)) terminal = frame;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
  results["browser before, MB"] = memory();
  await click(terminal.locator(".xterm-screen").first());
  await page.keyboard.type(process.env.COMMAND);
}
await time("open to file tree", async () => {
  if (process.env.COMMAND) await page.keyboard.press("Enter");
  else await page.goto(url, { waitUntil: "commit" });
  return async ({ timeout }) => {
    const end = performance.now() + timeout;
    for (;;) {
      for (const frame of page.frames()) {
        if (await frame.locator(".explorer-folders-view .monaco-list-row").count().catch(() => 0)) {
          code = frame;
          return;
        }
      }
      if (performance.now() > end) throw new Error("no file tree");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
});

await click(code.locator(".explorer-folders-view .monaco-list-row").first());
await pick("machine/index.ts");
await time("open a file", async () => {
  await page.keyboard.press("Enter");
  return shown(code.locator(".editor-instance .view-line span span").first());
});
// The file has errors of its own, as its dependencies are not installed. So: the
// time until those are all there, and then until one more, typed, is.
const errors = async () =>
  Number(
    await code.evaluate(
      () =>
        /Errors: (\d+)/.exec(document.getElementById("status.problems")?.ariaLabel ?? "")?.[1] ?? "0",
    ),
  );
async function settle(quiet) {
  const started = performance.now();
  let [count, last] = [await errors(), 0];
  for (;;) {
    const elapsed = performance.now() - started;
    const now = await errors();
    if (now !== count) [count, last] = [now, elapsed];
    if (count && elapsed - last > quiet) return [count, Math.round(last)];
    if (elapsed > 120_000) throw new Error("the errors do not settle");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const opened = performance.now();
const [own, settled] = await settle(8000);
results["TypeScript checks the opened file"] = settled;
results["errors of its own"] = own;
console.error("TypeScript", settled, own, Math.round(performance.now() - opened));

const editor = code.locator(".editor-instance .overflow-guard").first();
const end = engine === "webkit" ? "Meta+ArrowDown" : "Control+End";
await click(editor);
await page.keyboard.press(end);
results["TypeScript finds a new error"] = [];
for (let i = 0; i < 5; i++) {
  const [before] = await settle(3000);
  await page.keyboard.type(`\nconst wrong${i}: number = "x"`);
  const started = performance.now();
  await page.keyboard.type(";");
  while ((await errors()) <= before) {
    if (performance.now() - started > 60_000) throw new Error("no new error found");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  results["TypeScript finds a new error"].push(Math.round(performance.now() - started));
  if (!(await editor.innerText()).replace(/\s/g, " ").includes(`wrong${i}: number`))
    throw new Error("the text did not arrive");
}
console.error("new errors", results["TypeScript finds a new error"]);
await page.keyboard.press("Enter");
results["typing, ms per key"] = await (async () => {
  const keys = [];
  for (let i = 0; i < 40; i++) {
    const painted = code.evaluate(
      () =>
        new Promise((resolve) => {
          addEventListener(
            "keydown",
            (event) => {
              const seen = new MutationObserver(() => {
                seen.disconnect();
                requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - event.timeStamp)));
              });
              seen.observe(document.querySelector(".editor-instance .view-lines"), {
                subtree: true, childList: true, characterData: true,
              });
            },
            { once: true, capture: true },
          );
          setTimeout(() => resolve(NaN), 3000);
        }),
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    await page.keyboard.press("abcdefgh"[i % 8]);
    keys.push(await painted);
  }
  const good = keys.filter((key) => !Number.isNaN(key)).sort((a, b) => a - b);
  const at = (q) => Math.round(good[Math.floor((good.length - 1) * q)]);
  return `median ${at(0.5)}, p95 ${at(0.95)}, ${keys.length - good.length} missed`;
})();
console.error("typing", results["typing, ms per key"]);

await page.keyboard.press(`${mod}+Shift+F`);
const query = code.locator(".search-view .search-container textarea").first();
await query.waitFor();
await query.fill("function");
// The count rises as results arrive, so this is the time of its last change.
{
  const messages = code.locator(".search-view .messages");
  const started = performance.now();
  let [text, first, last] = ["", 0, 0];
  await page.keyboard.press("Enter");
  while (performance.now() - started < 120_000) {
    const now = await messages.innerText().catch(() => "");
    if (/\d+ results? in/.test(now) && now !== text) {
      text = now;
      last = performance.now() - started;
      first ||= last;
    }
    if (last && performance.now() - started - last > 5000) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  results["search, first results"] = Math.round(first);
  results["search, all results"] = Math.round(last);
  results["search found"] = text;
  console.error("search", first, last, text);
}

await click(editor);
await time("open a terminal", async () => {
  await page.keyboard.press("Control+Backquote");
  return shown(code.locator(".xterm-rows", { hasText: /[$#]/ }));
});
await time("run a command", async () => {
  await page.keyboard.type("echo $((6*7))x");
  await page.keyboard.press("Enter");
  return shown(code.locator(".xterm-rows", { hasText: "42x" }));
});
// Upstream's remote CLI, which asks this window through its socket.
await time("code FILE in its terminal", async () => {
  await page.keyboard.type("code README.md");
  await page.keyboard.press("Enter");
  return shown(code.locator(".tabs-container .tab.active", { hasText: "README.md" }));
});
results["browser after, MB"] = memory();
if (process.env.COMMAND) {
  const panes = () => page.frames().filter((frame) => frame.url().includes("folder=")).length;
  results["panes before the second"] = panes();
  await click(terminal.locator(".xterm-screen").first());
  await page.keyboard.type("code .");
  await time("second code . to file tree", async () => {
    await page.keyboard.press("Enter");
    return async ({ timeout }) => {
      const end = performance.now() + timeout;
      for (;;) {
        for (const frame of page.frames())
          if (
            frame !== code &&
            (await frame.locator(".explorer-folders-view .monaco-list-row").count().catch(() => 0))
          )
            return;
        if (performance.now() > end) throw new Error("no second file tree");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
  });
  results["browser with two, MB"] = memory();
}
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
console.log(JSON.stringify(results, null, 2));
await browser.close();
