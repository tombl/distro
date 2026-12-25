// Why TypeScript is slow in the guest:
//   TYPESCRIPT=PATH/typescript.js NODE=PATH node typescript.mjs native [ROUNDS]
//   DEMO=PATH/lowland-vscode node typescript.mjs all|interpreted|opt [ROUNDS]
// The same TypeScript checks the same files here and in the guest, with and
// without V8's compilers. V8 in the guest has an interpreter and TurboFan, but
// neither Sparkplug nor Maglev. Prints ms for each round in one process, and the
// CPU time of each thread, which other programs on the machine hardly change.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const [part = "all", rounds = "3"] = process.argv.slice(2);
const check = fileURLToPath(new URL("check.cjs", import.meta.url));

/** ms that each thread of a process has run, and has waited for a CPU. */
function threads(pid) {
  const times = new Map();
  for (const thread of readdirSync(`/proc/${pid}/task`))
    try {
      const name = readFileSync(`/proc/${pid}/task/${thread}/comm`, "utf8").trim();
      const [ran, queued] = readFileSync(`/proc/${pid}/task/${thread}/schedstat`, "utf8").split(" ").map((ns) => Math.round(ns / 1e6));
      times.set(thread, { name, ms: ran, queued });
    } catch {}
  return times;
}
/** The busiest threads between two readings. */
function busiest(before, after) {
  const used = [...after].map(([thread, { name, ms, queued }]) => ({ thread, name, ms: ms - (before.get(thread)?.ms ?? 0), queued: queued - (before.get(thread)?.queued ?? 0) }));
  const all = used.reduce((sum, { ms }) => sum + ms, 0);
  return `all threads ${all} ms; ${used.sort((a, b) => b.ms - a.ms).slice(0, 6).map(({ name, ms, queued }) => `${name} ${ms} (queued ${queued})`).join(", ")}`;
}

if (part === "native") {
  for (const [name, flags] of [
    ["everything", []],
    ["TurboFan and interpreter, as the guest", ["--no-sparkplug", "--no-maglev"]],
    ["interpreter only", ["--no-sparkplug", "--no-maglev", "--no-opt"]],
  ]) {
    // It waits for a line at the end, so that its threads can still be read.
    const child = spawn(process.env.NODE ?? process.execPath, [...flags, "-e", `process.argv=[0,0,...process.argv.slice(1)];require(${JSON.stringify(check)});process.stdin.once("data",()=>process.exit())`, process.env.TYPESCRIPT, rounds], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    await new Promise((resolve) => child.stdout.on("data", (data) => (out += data).includes("\n") && resolve()));
    console.log("native,", name + ":", out.trim(), "|", busiest(new Map(), threads(child.pid)));
    child.stdin.end("\n");
  }
  process.exit();
}
const { open, tab, sleep } = await import("./lib.mjs");
const { browser, page, terminal, focus, run, put } = await open(process.env.ENGINE ?? "chromium");
await put("/tmp/check.cjs", readFileSync(check, "utf8"));
await put("/tmp/trace.cjs", readFileSync(new URL("trace.cjs", import.meta.url), "utf8"));
const lib = "/usr/lib/code/extensions/node_modules/typescript/lib/typescript.js";
if (part === "opt") {
  await run(`echo | MARK=1 node --trace-opt --trace-deopt /tmp/check.cjs ${lib} ${rounds} >/tmp/trace`, 400_000);
  console.log("guest, optimizing:", (await run("node /tmp/trace.cjs /tmp/trace")).match(/\{"rounds.*\}/)?.[0]);
} else {
  const flags = part === "interpreted" ? "--no-opt" : "";
  const before = threads(tab());
  await focus();
  await page.keyboard.insertText(`clear; node ${flags} /tmp/check.cjs ${lib} ${rounds}`);
  await page.keyboard.press("Enter");
  if (process.env.PERF) {
    // PERF=FILE profiles the busiest worker for ten seconds, from the second on.
    const [skip, length] = (process.env.PERF_AT ?? "4,10").split(",");
    await sleep(skip * 1000);
    const start = threads(tab());
    await sleep(1000);
    const [hot] = [...threads(tab())]
      .filter(([, { name }]) => name.startsWith("Dedicated"))
      .sort((a, b) => b[1].ms - (start.get(b[0])?.ms ?? 0) - a[1].ms + (start.get(a[0])?.ms ?? 0));
    spawn("perf", ["record", "-q", "-e", "cycles:u", "-F", "499", "-t", hot[0], "-o", process.env.PERF, "--", "sleep", length], { stdio: ["ignore", "ignore", "inherit"] });
  }
  // Its worker, and the CPU time it used, are gone once the program ends.
  let out;
  for (const end = Date.now() + 400_000; !out && Date.now() < end; await sleep(200))
    out = /\{"load.*"heap":\d+\}/.exec((await terminal.evaluate(() => document.querySelector(".xterm-rows").innerText)).replace(/\s/g, ""))?.[0];
  console.log(`guest, ${part}:`, out, "|", busiest(before, threads(tab())));
}
await browser.close();
process.exit();
