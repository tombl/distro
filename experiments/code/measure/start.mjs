// Where the time from `code .` to the file tree goes:
//   DEMO=PATH/lowland-vscode node start.mjs chromium|firefox plain|warm|cache|running
// plain:   as people run it.
// warm:    a server ran before and was stopped. The control for the next two.
// cache:   as warm, but that server left V8's code cache (NODE_COMPILE_CACHE).
// running: as warm, but that server still runs.
import { readFileSync } from "node:fs";
import { open, sleep, tree } from "./lib.mjs";
const [engine = "chromium", variant = "plain"] = process.argv.slice(2);
if (!["plain", "warm", "cache", "running"].includes(variant)) throw new Error("no variant " + variant);
const { browser, page, frame, run, put, focus } = await open(engine);
await put("/tmp/probe.cjs", readFileSync(new URL("probe.cjs", import.meta.url), "utf8"));
await run("export NODE_OPTIONS='--require /tmp/probe.cjs'");
if (variant === "cache") await run("export NODE_COMPILE_CACHE=/root/code-cache");

// The guest's clock was 0.4 s behind the page's, so its marks are moved by the difference.
await focus();
await page.keyboard.insertText(
  `clear; NODE_OPTIONS= node -e 'console.log("ready");process.stdin.once("data",()=>{const t=Date.now();console.log("clock",t,Math.round(t-performance.timeOrigin-performance.now()),"end");process.exit()})'`,
);
await page.keyboard.press("Enter");
await frame(".xterm-rows", (text) => /^\s*ready/m.test(text), { limit: 15_000 });
const before = Date.now();
await page.keyboard.press("Enter");
const shell = await frame(".xterm-rows", (text) => /clock \d+ -?\d+ end/.test(text), { limit: 15_000 });
const after = Date.now();
const [, guest, origin] = /clock (\d+) (-?\d+) end/
  .exec((await shell.evaluate(() => document.querySelector(".xterm-rows").innerText)).replaceAll("\u00a0", " "))
  .map(Number);
const ahead = Math.round(guest - (before + after) / 2);

if (variant !== "plain") {
  // With the function that `code` itself uses, which logs to server.log.
  await run("code --version >/dev/null 2>&1; sed '/^shift$/,$d' /usr/lib/code/open >/tmp/server.sh");
  try {
    await run("sh -c '. /tmp/server.sh; start_server'", 25_000);
  } catch (error) {
    await page.keyboard.press("Control+C");
    throw new Error(`${error.message}\nserver.log: ${await run("tail -5 ~/.vscode-server-oss/server.log", 5000)}`);
  }
  await sleep(2000);
  const server = "$(grep server-main.js /tmp/marks | tail -1 | cut -d, -f2)";
  if (variant === "cache")
    console.log("code cache, KiB:", (await run(`kill -USR2 ${server}; sleep 1; du -sk /root/code-cache`)).match(/(\d+)\/root\/code-cache$/)?.[1]);
  if (variant !== "running") await run(`kill -9 ${server}; sleep 1`);
}
await run(": >/tmp/marks");
await focus();
await page.keyboard.insertText("code .");
const enter = Date.now();
await page.keyboard.press("Enter");
const pane = await frame(tree);
const shown = Date.now();
const inPane = await pane.evaluate(() => {
  const at = (ms) => Math.round(performance.timeOrigin + ms);
  const page = performance.getEntriesByType("navigation")[0];
  return {
    opened: at(0),
    html: at(page.responseEnd),
    files: performance
      .getEntriesByType("resource")
      .map((file) => [file.name.split("/").pop().split("?")[0], at(file.startTime), at(file.responseEnd), file.decodedBodySize])
      .sort((a, b) => b[2] - b[1] - (a[2] - a[1]))
      .slice(0, 8),
    marks: performance.getEntriesByType("mark").filter((mark) => /^code\/(will|did)(?!CreateWorkbenchContribution)/.test(mark.name))
      .map((mark) => [mark.name, at(mark.startTime)]),
  };
});
await sleep(1000);
const marks = [...(await run("cat /tmp/marks")).matchAll(/\["([^"]*)",(\d+),"([^"]*)",(\d+)\]/g)].map(
  ([, name, , event, at]) => [`${name || "node"} ${event}`, Number(at) - ahead],
);
const relative = ([name, at, ...rest]) => [at - enter, name, ...rest];
console.log(JSON.stringify({ engine, variant, "file tree, ms": shown - enter }));
console.log(`The guest's clock differs from the page's by ${ahead} ms, give or take ${Math.ceil((after - before) / 2)}; corrected below. Node's "start" is off by ${origin} ms.`);
console.log("ms after Enter, what");
for (const [at, name] of [
  ...marks,
  ["pane opened", inPane.opened],
  ["pane's HTML received", inPane.html],
  ...inPane.files.flatMap(([name, from, to, size]) => [
    [`asks for ${name}`, from],
    [`received ${name}, ${Math.round(size / 1024)} KiB`, to],
  ]),
  ...inPane.marks,
  ["file tree shown", shown],
]
  .map(relative)
  .sort((a, b) => a[0] - b[0]))
  if (at <= shown - enter) console.log(String(at).padStart(6), name);

if (variant === "plain") {
  // Node alone, and only reading the server's files, without compiling them.
  await run(
    `NODE_OPTIONS= node -e 'const f=require("fs"),r=[];for(const p of ["server-main.js","server-cli.js","vs/code/browser/workbench/workbench.js"])for(let i=0;i<2;i++){const t=performance.now();f.readFileSync("/usr/lib/code/out/"+p);r.push(Math.round(performance.now()-t))}console.log("reads",JSON.stringify(r))'`,
  ).then((text) => console.log("ms to read server-main.js, server-cli.js, workbench.js, twice each:", text.match(/\[[\d,]+\]$/)?.[0]));
  const starts = await run("for i in 1 2 3; do NODE_OPTIONS= sh -c 'time node -e 0' 2>&1 | grep real; done");
  console.log("node -e 0:", starts.match(/real0m[\d.]+s/g)?.join(" "));
}
await browser.close();
process.exit();
