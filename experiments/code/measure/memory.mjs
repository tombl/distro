// Where Chromium's memory goes with VS Code open:
//   DEMO=PATH/lowland-vscode CHROME=PATH node memory.mjs OUT [SETUP]
// SETUP is a command for the guest's shell before `code .`, JS_FLAGS are V8's.
// Chrome's sandbox gives a tab RLIMIT_DATA = 8 GiB, which counts private
// writable mappings, touched or not. This runs without the sandbox, so that a
// run past the limit still gets measured, and sorts those mappings by owner.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { open, sleep, tab, tree } from "./lib.mjs";
const [out, setup] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const M = 2 ** 20;
const G = 2 ** 30;

const status = (pid, name) =>
  Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0);

/** An address in each thread's stack. */
const stacks = (pid) =>
  readdirSync(`/proc/${pid}/task`).flatMap((thread) => {
    try {
      const pointer = /^-?\d+ .*?(0x[0-9a-f]+) 0x[0-9a-f]+$/.exec(readFileSync(`/proc/${pid}/task/${thread}/syscall`, "utf8").trim());
      return pointer ? [parseInt(pointer[1], 16)] : [];
    } catch {
      return [];
    }
  });

/** MiB that count against the limit, and resident, by owner. */
function owners(smaps, pointers) {
  const maps = [];
  for (const line of smaps.split("\n")) {
    const map = /^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \d+\s*(.*)/.exec(line);
    if (map) maps.push({ from: parseInt(map[1], 16), to: parseInt(map[2], 16), mode: map[3], name: map[4], rss: 0 });
    else if (line.startsWith("Rss:")) maps.at(-1).rss = Number(/\d+/.exec(line)[0]) / 1024;
  }
  const spans = [];
  for (const { from, to } of maps)
    if (spans.at(-1)?.to === from) spans.at(-1).to = to;
    else spans.push({ from, to });
  const counted = maps.filter(({ mode, name }) => mode[1] === "w" && mode[3] === "p" && name !== "[stack]");
  const cage = spans.find(({ from, to }) => to - from >= 1000 * G);
  const inside = ({ from }) => cage && from >= cage.from && from < cage.to;
  const base = Math.floor((counted.find(inside)?.from ?? 0) / (4 * G)) * 4 * G;
  const sums = {};
  const memories = [];
  const add = (owner, size, rss, count = 1) => {
    const sum = (sums[owner] ??= { counted: 0, maps: 0, resident: 0 });
    sum.counted += size;
    sum.maps += count;
    sum.resident += rss;
  };
  for (const { from, to, mode, name, rss } of counted) {
    let size = (to - from) / M;
    // Each stack is 8 MiB. The kernel joins one that touches another mapping to it.
    const threads = pointers.filter((at) => at >= from && at < to).length;
    if (threads) {
      add("thread stacks", threads * 8, 0, threads);
      size -= threads * 8;
    }
    if (inside({ from })) {
      const at = from - base;
      if (at < 4 * G) add("JS heaps", size, rss);
      else if (size > 135 && size < 137 && at < 32 * G) add("disk image", size, rss);
      else if (at >= 32 * G || size > 2.01) {
        memories.push(Math.round(size));
        add("wasm memories", size, rss);
      } else add("array buffers", size, rss);
    } else if (mode.includes("x")) add(size > 400 ? "V8 code range" : "wasm code", size, rss);
    else if (name) add("files", size, rss);
    else add("malloc and other", size, rss);
  }
  return { sums, memories: memories.sort((a, b) => b - a) };
}

const { browser, page, terminal, frame, focus, run } = await open("chromium");
const result = { flags: process.env.JS_FLAGS, setup, steps: {} };
async function snapshot(name) {
  const pid = tab();
  const smaps = readFileSync(`/proc/${pid}/smaps`, "utf8");
  writeFileSync(`${out}/${name}.smaps`, smaps);
  const { sums, memories } = owners(smaps, stacks(pid));
  const step = {
    "counted, MiB": Math.round(status(pid, "VmData") / 1024),
    "resident, MiB": Math.round(status(pid, "VmRSS") / 1024),
    threads: status(pid, "Threads"),
    memories,
    owners: Object.fromEntries(
      Object.entries(sums)
        .sort((a, b) => b[1].counted - a[1].counted)
        .map(([owner, sum]) => [owner, Object.values(sum).map(Math.round)]),
    ),
  };
  result.steps[name] = step;
  console.log(name, JSON.stringify(step));
}
/** What Chrome itself says about malloc. */
async function dump() {
  const cdp = await browser.newBrowserCDPSession();
  const events = [];
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  await cdp.send("Tracing.start", {
    traceConfig: { includedCategories: ["disabled-by-default-memory-infra"], excludedCategories: ["*"], memoryDumpConfig: { triggers: [] } },
    transferMode: "ReportEvents",
  });
  await cdp.send("Tracing.requestMemoryDump", { levelOfDetail: "detailed" });
  const complete = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.end");
  await complete;
  const pid = Number(tab());
  writeFileSync(`${out}/dump.json`, JSON.stringify(events.filter((event) => event.pid === pid)));
}
try {
  await sleep(3000);
  if (setup) await run(setup);
  await snapshot("shell");
  await focus();
  await page.keyboard.insertText("code .");
  await page.keyboard.press("Enter");
  const code = await frame(tree);
  await sleep(10_000);
  await snapshot("code");
  const show = async (name) => {
    await page.keyboard.press("Control+p");
    await code.locator(".quick-input-widget input").first().waitFor();
    await page.keyboard.type(name);
    await code.locator(".quick-input-list .monaco-list-row", { hasText: name }).first().waitFor();
    await page.keyboard.press("Enter");
    await code.locator(".tabs-container .tab.active", { hasText: name }).waitFor();
    await sleep(8000);
  };
  await code.locator(tree).first().click();
  await show("main.ts");
  await snapshot("typescript");
  await page.keyboard.press("Control+Backquote");
  await sleep(5000);
  await page.keyboard.press("Control+Shift+f");
  await sleep(2000);
  await page.keyboard.type("greet");
  await page.keyboard.press("Enter");
  await sleep(4000);
  await show("README.md");
  await snapshot("readme");
  if (process.env.DUMP) await dump();
  const processes = await run(
    "for d in /proc/[0-9]*; do c=$(tr '\\0' ' ' <$d/cmdline 2>/dev/null) && [ \"$c\" ] && set -- $d/task/* && echo \"${d#/proc/}:$#:$c\" | sed 's,/usr/lib/code/,,g;s,/usr/bin/,,g;s,extensions/,,g' | cut -c1-90 | tr '\\n' ';'; done",
  );
  result.processes = processes.split(";");
  await page.screenshot({ path: `${out}/end.png` });
  console.log(result.processes.join("\n"));
} finally {
  writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 1));
  await browser.close();
}
process.exit();
