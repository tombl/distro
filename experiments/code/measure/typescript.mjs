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

/** ms of CPU time that each thread of a process has used, by thread. */
function threads(pid) {
  const times = new Map();
  for (const thread of readdirSync(`/proc/${pid}/task`))
    try {
      const [name, rest] = readFileSync(`/proc/${pid}/task/${thread}/stat`, "utf8").split(") ");
      const fields = rest.split(" ");
      times.set(thread, { name: name.replace(/^\d+ \(/, ""), ms: (Number(fields[11]) + Number(fields[12])) * 10 });
    } catch {}
  return times;
}
/** The busiest threads between two readings. */
function busiest(before, after) {
  const used = [...after].map(([thread, { name, ms }]) => ({ name, ms: ms - (before.get(thread)?.ms ?? 0) }));
  const all = used.reduce((sum, { ms }) => sum + ms, 0);
  return `all threads ${all} ms; ${used.sort((a, b) => b.ms - a.ms).slice(0, 6).map(({ name, ms }) => `${name} ${ms}`).join(", ")}`;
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
const { open, tab } = await import("./lib.mjs");
const { browser, run, put } = await open(process.env.ENGINE ?? "chromium");
await put("/tmp/check.cjs", readFileSync(check, "utf8"));
const lib = "/usr/lib/code/extensions/node_modules/typescript/lib/typescript.js";
if (part === "opt") {
  // How often V8 compiles and gives up again, and how long TurboFan takes.
  await run(`node --trace-opt --trace-deopt /tmp/check.cjs ${lib} ${rounds} >/tmp/trace`, 400_000);
  for (const [name, pattern] of [["compiled", "completed optimizing"], ["bailed out", "bailout (kind"], ["aborted", "aborted optimizing"]])
    console.log(`guest, ${name}:`, (await run(`grep -c '${pattern}' /tmp/trace`)).match(/\d+$/)?.[0]);
} else {
  const flags = part === "interpreted" ? "--no-opt" : "";
  const before = threads(tab());
  const out = (await run(`node ${flags} /tmp/check.cjs ${lib} ${rounds}`, 400_000)).match(/\{"load.*\}/)?.[0];
  console.log(`guest, ${part}:`, out, "|", busiest(before, threads(tab())));
}
await browser.close();
process.exit();
