// usage: node disks.mjs <distro checkout> <extra disks> <cpus>
// Prints how many disks the guest sees, and the time to boot until the first command and to power off.
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
const [checkout, extra, cpus] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(`${checkout}/packages/lowland/${path}`));
const { bootMachine, blockDevice } = await load("dist/machine/index.js");
const { guestAgent } = await load("dist/guest/index.js");
const root = await readFile(`${process.env.LOWLAND_TEST_ASSETS}/rootfs.erofs`);
const disk = (bytes) => blockDevice({ capacity: bytes.byteLength, read(o, t) { const s = bytes.subarray(o, o + t.byteLength); t.set(s); return s.byteLength; } });
const agent = guestAgent();
const start = performance.now();
const machine = await bootMachine({ cpus: Number(cpus), plugins: [disk(root), agent, ...Array.from({ length: Number(extra) }, () => disk(new Uint8Array(4096)))] });
const { stdout } = await agent.run(["sh", "-c", "ls /sys/block | grep -c vd"]);
const booted = performance.now();
void agent.run(["poweroff", "-f"]).catch(() => {});
await Promise.race([machine.closed.catch(() => {}), new Promise((r) => setTimeout(r, 20000))]);
console.log(`RESULT disks=${new TextDecoder().decode(stdout).trim()} boot=${Math.round(booted - start)}ms poweroff=${Math.round(performance.now() - booted)}ms`);
process.exit(0);
