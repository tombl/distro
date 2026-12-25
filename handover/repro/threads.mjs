// usage: node threads.mjs <root> <guest command>: CPU use of each host thread over 2 s while the command runs
import { readFile } from "node:fs/promises"; import { readdirSync, readFileSync } from "node:fs"; import { disk } from "./scenarios.mjs";
const r = process.argv[2]; const { bootMachine, blockDevice } = await import(`${r}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`${r}/packages/lowland/dist/guest/index.js`);
const guest = guestAgent(); const machine = await bootMachine({ cpus: 2, plugins: [guest, disk(blockDevice, new Uint8Array(await readFile(new URL("img-erofs", import.meta.url))))] });
await new Promise((f) => setTimeout(f, 1500));
void guest.exec(["sh", "-c", process.argv[3]]);
await new Promise((f) => setTimeout(f, 1000));
const snap = () => Object.fromEntries(readdirSync("/proc/self/task").map((t) => { try { const s = readFileSync(`/proc/self/task/${t}/stat`, "utf8"); const f = s.slice(s.lastIndexOf(")") + 2).split(" "); const st = readFileSync(`/proc/self/task/${t}/status`, "utf8"); return [t, { ticks: +f[11] + +f[12], cpu: f[36], name: /Name:\s*(.*)/.exec(st)[1], sw: +/\nvoluntary_ctxt_switches:\s*(\d+)/.exec(st)[1] }]; } catch { return [t, null]; } }));
const a = snap(); await new Promise((f) => setTimeout(f, 2000)); const b = snap();
console.log(r.split("/").at(-1), "threads", Object.keys(b).length);
for (const [t, x] of Object.entries(b)) if (x && a[t] && (x.ticks - a[t].ticks >= 1 || x.sw - a[t].sw >= 5)) console.log(`  ${x.name.padEnd(16)} ${((x.ticks - a[t].ticks) / 2).toFixed(1).padStart(6)} %  wakeups/s ${((x.sw - a[t].sw) / 2).toFixed(0)}  on cpu ${x.cpu}`);
process.exit();
