// mem.mjs demo|workers URL OUT: Chromium with its sandbox, limit raised; smaps, and Chrome's own memory dump, after each step
import { createRequire } from "node:module"; import { execSync } from "node:child_process"; import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const { default: playwright } = await import(createRequire("/home/user/workspace/wt-node/packages/browser-tests/package.json").resolve("@playwright/test"));
const [kind, url, out] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const browser = await playwright.chromium.launch({ executablePath: process.env.CHROME, chromiumSandbox: true, args: process.env.JSFLAGS ? ["--js-flags=" + process.env.JSFLAGS] : [] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }); const cdp = await browser.newBrowserCDPSession();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = () => readdirSync("/proc").filter((p) => /^\d+$/.test(p)).map((p) => { try { return readFileSync(`/proc/${p}/cmdline`, "utf8").includes("type=renderer") ? [Number(/VmData:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"))[1]), p] : [0, p]; } catch { return [0, p]; } }).sort((a, b) => b[0] - a[0])[0][1];
async function snap(name, dump) {
  const p = tab(); writeFileSync(`${out}/${name}.smaps`, readFileSync(`/proc/${p}/smaps`)); console.log(name, "pid", p, /VmData.*/.exec(readFileSync(`/proc/${p}/status`, "utf8"))[0], "threads", readdirSync(`/proc/${p}/task`).length);
  if (!dump) return;
  const events = []; cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["disabled-by-default-memory-infra"], excludedCategories: ["*"], memoryDumpConfig: { triggers: [] } }, transferMode: "ReportEvents" });
  try { console.log("dump", (await cdp.send("Tracing.requestMemoryDump", { levelOfDetail: "detailed" })).success); } catch (e) { console.log("dump failed", e.message); }
  const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r)); await cdp.send("Tracing.end"); await done;
  writeFileSync(`${out}/${name}.trace.json`, JSON.stringify({ pid: Number(p), events }));
}
const find = async (sel, test) => { const end = Date.now() + 60000; for (;;) { for (const f of page.frames()) { const t = await f.locator(sel).first().innerText({ timeout: 200 }).catch(() => undefined); if (t !== undefined && test(t.replaceAll(" ", " "))) return f; } if (Date.now() > end) throw new Error("timeout " + sel); await sleep(50); } };
try {
  if (kind === "workers") {
    await page.route("**/control", (r) => r.fulfill({ contentType: "text/html", body: "<p>x", headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" } }));
    await page.goto(new URL("/control", url).href); await sleep(1000); execSync(`sudo -n prlimit --pid ${tab()} --data=68719476736:68719476736`); await snap("w0");
    for (const [n, total] of [[50, 50], [50, 100]]) {
      await page.evaluate(async (n) => { globalThis.ws ??= []; const u = URL.createObjectURL(new Blob(["postMessage(1);onmessage=()=>{}"], { type: "text/javascript" })); await Promise.all(Array.from({ length: n }, () => new Promise((r) => { const w = new Worker(u, { type: "module" }); ws.push(w); w.onmessage = r; }))); }, n);
      await sleep(2000); await snap("w" + total);
    }
  } else {
    await page.goto(url); const f = await find(".xterm-rows", (t) => /project #/.test(t)); execSync(`sudo -n prlimit --pid ${tab()} --data=68719476736:68719476736`); await sleep(3000); await snap("0-shell");
    await f.locator(".xterm-screen").first().click(); await page.keyboard.type("code ."); await page.keyboard.press("Enter"); const c = await find(".explorer-folders-view .monaco-list-row", () => true); await sleep(10000); await snap("1-code");
    const open = async (n) => { await page.keyboard.press("Control+p"); await sleep(1000); await page.keyboard.type(n); await sleep(2000); await page.keyboard.press("Enter"); await sleep(8000); };
    await c.locator(".explorer-folders-view .monaco-list-row").first().click(); await open("main.ts"); await snap("2-main");
    await page.keyboard.press("Control+Backquote"); await sleep(6000); await page.keyboard.type("true");await page.keyboard.press("Enter"); await sleep(5000);
    await page.keyboard.press("Control+Shift+f"); await sleep(2000); await page.keyboard.type("greet"); await page.keyboard.press("Enter"); await sleep(5000); await open("README.md"); await snap("5-readme");
    // The guest's processes, in the Terminal pane: PID, threads, command.
    await f.locator(".xterm-screen").first().click(); await page.keyboard.type("clear; for p in $(ls /proc | grep '^[0-9]' | sort -n); do c=$(tr '\\0' ' ' </proc/$p/cmdline | sed 's,/usr/lib/code/,,g;s,/usr/bin/,,g;s,extensions/,,g' | cut -c1-54); [ -z \"$c\" ] || echo $p $(ls /proc/$p/task | wc -l) $c; done"); await page.keyboard.press("Enter"); await sleep(4000); console.log((await f.locator(".xterm-rows").first().innerText()).replaceAll(" ", " ")); await page.screenshot({ path: `${out}/end.png` });
  }
} finally { await browser.close(); }
