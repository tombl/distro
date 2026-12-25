// usage: node bench-node.mjs [runs]: alternates main and this change, a new process for each run
import { execFileSync } from "node:child_process"; import { readFile } from "node:fs/promises"; import { bench, summary } from "./benchlib.mjs";
const roots = { main: "/home/user/workspace/main", new: "/home/user/workspace/repo" };
if (process.argv[2] === "one") {
  const r = roots[process.argv[3]];
  const { bootMachine, blockDevice } = await import(`${r}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`${r}/packages/lowland/dist/guest/index.js`);
  const erofs = new Uint8Array(await readFile(new URL("img-erofs", import.meta.url)));
  const c = process.cpuUsage(); const out = await bench({ bootMachine, blockDevice, guestAgent, erofs });
  const u = process.cpuUsage(c); out.host_cpu_ms = (u.user + u.system) / 1000; out.peak_rss_mb = process.resourceUsage().maxRSS / 1024;
  console.log("@" + JSON.stringify(out)); process.exit();
}
const runs = { main: [], new: [] };
for (let i = 0; i < Number(process.argv[2] ?? 7); i++) for (const v of i % 2 ? ["new", "main"] : ["main", "new"])
  runs[v].push(JSON.parse(execFileSync(process.execPath, [new URL(import.meta.url).pathname, "one", v], { encoding: "utf8" }).split("@").at(-1)));
summary(runs);
