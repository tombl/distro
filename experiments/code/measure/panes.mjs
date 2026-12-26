// Do several VS Code panes fit in one page? The first has a TypeScript file open.
//   DEMO=PATH/lowland-vscode node panes.mjs chromium|firefox [COUNT]
// Prints the memory of the page's process, in MiB. "code" is what the
// browser compiled: Firefox allows 2044 MiB for each process.
import { readdirSync, readFileSync } from "node:fs";
import { open, sleep, tree } from "./lib.mjs";
const [engine = "firefox", count = "3"] = process.argv.slice(2);
const { browser, page, frame, focus, errors } = await open(engine);
const mib = (bytes) => Math.round(bytes / 2 ** 20);

/** The largest process of this browser's tabs, which are this script's descendants. */
function memory() {
  const parents = new Map(), found = [];
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const field = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(status)?.[1] ?? 0);
      parents.set(pid, String(field("PPid")));
      found.push({ pid, used: mib(field("VmRSS") * 1024), threads: field("Threads") });
    } catch {}
  const mine = (pid) => pid === String(process.pid) || (parents.has(pid) && mine(parents.get(pid)));
  const [largest] = found.filter(({ pid }) => mine(pid)).sort((a, b) => b.used - a.used);
  let code = 0;
  for (const line of readFileSync(`/proc/${largest.pid}/maps`, "utf8").split("\n")) {
    const [, from, to] = /^(\w+)-(\w+) ..x. 0+ 00:00 0\s*$/.exec(line) ?? [];
    if (from) code += parseInt(to, 16) - parseInt(from, 16);
  }
  return JSON.stringify({ code: mib(code), used: largest.used, threads: largest.threads });
}

console.log("shell", memory());
const panes = [];
for (let n = 1; n <= Number(count); n++) {
  const start = Date.now();
  try {
    await focus();
    await page.keyboard.insertText(n === 1 ? "code ." : `mkdir -p /root/other${n}; code /root/other${n}; :`);
    await page.keyboard.press("Enter");
    // An empty folder has no rows in its tree.
    panes.push(await frame(n === 1 ? tree : ".explorer-folders-view", undefined, { not: panes, limit: 40_000 }));
  } catch (error) {
    console.log("pane", n, "failed:", error.message.split("\n")[0], memory());
    break;
  }
  if (n === 1) {
    await panes[0].locator(tree).first().click();
    await page.keyboard.press("Control+p");
    await panes[0].locator(".quick-input-widget input").first().waitFor();
    await page.keyboard.type("main.ts");
    await panes[0].locator(".quick-input-list .monaco-list-row", { hasText: "main.ts" }).first().waitFor();
    await page.keyboard.press("Enter");
    await panes[0].locator(".editor-instance .view-line span span").first().waitFor();
    await sleep(8000);
  }
  console.log("pane", n, "after", Date.now() - start, "ms", memory());
  await sleep(1500);
}
console.log([...new Set(errors)].filter((text) => /memory/i.test(text)).join("\n") || "no error about memory");
await browser.close();
process.exit();
