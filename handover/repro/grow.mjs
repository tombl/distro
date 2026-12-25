// usage: ROOT=.. node grow.mjs <victims: busy|sleep|none> <MB per file> <rounds>: live output of the "memory grows" case
import { readFile } from "node:fs/promises"; import { disk } from "./scenarios.mjs";
const [, , victim, mb, rounds] = process.argv; const r = process.env.ROOT; const { bootMachine, blockDevice } = await import(`${r}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`${r}/packages/lowland/dist/guest/index.js`);
const guest = guestAgent(); await bootMachine({ cpus: 4, plugins: [guest, disk(blockDevice, new Uint8Array(await readFile(new URL("img-erofs", import.meta.url))))] });
const start = { busy: "busy count ${j}00000000 &", sleep: "sleep 100 &", none: ":" }[victim];
const kill = victim === "none" ? ":" : "kill -9 $p";
const sh = `grep MemTotal /proc/meminfo; mkdir -p /tmp/t; mount -t tmpfs -o size=1500m t /tmp/t; for i in $(seq ${rounds}); do p=; for j in 1 2 3 4 5 6; do ${start}${victim === "none" ? "" : ' p="$p $!"'}; done; sleep 0.15; ${kill}; for k in 1 2 3 4; do dd if=/dev/zero of=/tmp/t/$i.$k bs=1M count=${mb} 2>&1 | grep -v records; done; echo round $i $(grep MemFree /proc/meminfo) $(cut -d' ' -f1 /proc/uptime); done; echo finished`;
const child = await guest.exec(["sh", "-c", sh]); const t0 = performance.now();
const print = async (s) => { const d = new TextDecoder(); for await (const c of s) process.stdout.write(d.decode(c).split("\n").filter((l) => l && !/Killed/.test(l)).map((l) => `${Math.round(performance.now() - t0)} ${l}\n`).join("")); };
void print(child.stdout); void print(child.stderr);
await Promise.race([child.status, new Promise((f) => setTimeout(f, 16000))]); await new Promise((f) => setTimeout(f, 200)); console.log("END", Math.round(performance.now() - t0)); process.exit();
