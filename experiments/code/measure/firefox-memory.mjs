// Where Firefox's memory goes with a second VS Code window:
//   DEMO=PATH/lowland-vscode node firefox-memory.mjs [1|2]
// After each window, Firefox writes the report that about:memory shows (it does
// so on Linux when it gets the signal SIGRTMIN), and this prints the largest parts.
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.TMPDIR = mkdtempSync(join(tmpdir(), "firefox-memory-"));
const { open, sleep, tree } = await import("./lib.mjs");
const windows = Number(process.argv[2] ?? 2);
const { browser, page, frame, focus, errors } = await open("firefox");

const field = (pid, name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0);
const mine = () => {
  const children = new Map();
  for (const id of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
    try {
      const parent = Number(readFileSync(`/proc/${id}/stat`, "utf8").split(") ").at(-1).split(" ")[1]);
      children.set(parent, [...(children.get(parent) ?? []), Number(id)]);
    } catch {}
  const all = (pid) => [pid, ...(children.get(pid) ?? []).flatMap(all)];
  return all(process.pid).filter((pid) => {
    try {
      return /firefox[^/]*$/.test(readlinkSync(`/proc/${pid}/exe`));
    } catch {
      return false;
    }
  });
};
const reports = (directory) =>
  readdirSync(directory, { recursive: true })
    .map((name) => join(directory, name))
    .filter((name) => /memory-report.*\.json\.gz$/.test(name));

async function snapshot(title) {
  const pids = mine();
  console.log(`== ${title}`);
  for (const pid of pids)
    if (field(pid, "VmRSS") > 200_000)
      console.log(
        `process ${pid}: ${Math.round(field(pid, "VmRSS") / 1024)} MiB resident, ${Math.round(field(pid, "VmData") / 1024)} MiB private, ` +
          `${(field(pid, "VmSize") / 2 ** 30).toFixed(2)} TiB address space, ${field(pid, "Threads")} threads, ` +
          `${readFileSync(`/proc/${pid}/maps`, "utf8").split("\n").length} mappings`,
      );
  const old = new Set(reports(process.env.TMPDIR));
  process.kill(pids[0], 34);
  let file;
  for (let i = 0; i < 300 && !file; i++) {
    await sleep(100);
    file = reports(process.env.TMPDIR).find((name) => !old.has(name) && !/incomplete/.test(name) && statSync(name).size);
  }
  if (!file) return console.log("Firefox wrote no report");
  await sleep(500);
  const sums = new Map();
  for (const { process: name, path, units, amount } of JSON.parse(gunzipSync(readFileSync(file))).reports) {
    if (units !== 0 || !/localhost/.test(name) || !path.startsWith("explicit/")) continue;
    // One line for all workers, all addresses and all scripts.
    const parts = path
      .replace(/worker\([^)]*\)/g, "worker")
      .replace(/class\(([^,)]*)[^)]*\)/g, "class $1")
      .replace(/\(.*?\)/g, "")
      .split("/");
    const key = [...parts.slice(1, 2), ...parts.slice(2).slice(-4)].join("/");
    const [bytes, count, largest] = sums.get(key) ?? [0, 0, 0];
    sums.set(key, [bytes + amount, count + 1, Math.max(largest, amount)]);
  }
  // Workers that share a module or a memory may each report all of it, so a sum
  // can be more than the process has resident.
  console.log("the page's process: MiB in all, reports, MiB in the largest");
  const mib = (bytes) => String(Math.round(bytes / 2 ** 20)).padStart(6);
  for (const [key, [bytes, count, largest]] of [...sums].sort((a, b) => b[1][0] - a[1][0]).slice(0, 15))
    console.log(mib(bytes), String(count).padStart(5), mib(largest), key);
  console.log(file);
}
await snapshot("the shell");
const panes = [];
for (let i = 1; i <= windows; i++) {
  await focus();
  await page.keyboard.insertText("code .");
  await page.keyboard.press("Enter");
  try {
    panes.push(await frame(tree, undefined, { not: panes }));
    console.log(`window ${i}: file tree shown`);
  } catch (error) {
    console.log(`window ${i}: ${error.message}`);
  }
  await sleep(5000);
  await snapshot(`window ${i}`);
}
console.log("errors in the page:", [...new Set(errors)].slice(0, 12));
await browser.close();
process.exit();
