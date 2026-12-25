// usage: node irqmem2.mjs <distro checkout> <kernel> <extra disks> <cpus>   (checkout from distro#700 or later)
// Memory and disks the guest sees, then unbinds and binds a disk again 20 times and reads it.
import { pathToFileURL } from "node:url"; import { readFile, copyFile } from "node:fs/promises";
const [checkout, kernel, extra, cpus] = process.argv.slice(2);
await copyFile(`/home/user/workspace/kernels/${kernel}.wasm`, `${checkout}/packages/lowland/vmlinux.wasm`);
const load = (p) => import(pathToFileURL(`${checkout}/packages/lowland/dist/${p}/index.js`));
const { bootMachine, blockDevice } = await load("machine"); const { guestAgent, MountFlags } = await load("guest");
const root = await readFile(`${process.env.LOWLAND_TEST_ASSETS}/rootfs.erofs`);
const disk = (b) => blockDevice({ capacity: b.byteLength, read(o, t) { const s = b.subarray(o, o + t.byteLength); t.set(s); return s.byteLength; } });
const agent = guestAgent(); const small = Array.from({ length: +extra }, (_, i) => disk(new Uint8Array(4096).fill(i & 255)));
const machine = await bootMachine({ cpus: +cpus, plugins: [disk(root), agent, ...small] });
const guest = await agent.init(machine);
for (const p of ["/lower", "/overlay", "/system"]) await guest.fs.mkdir(p);
await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY }); await guest.mount("tmpfs", "/overlay", { type: "tmpfs" });
await guest.fs.mkdir("/overlay/upper"); await guest.fs.mkdir("/overlay/work");
await guest.mount("overlay", "/system", { type: "overlay", data: "lowerdir=/lower,upperdir=/overlay/upper,workdir=/overlay/work" });
await guest.enterRoot("/system"); await guest.mount("tmpfs", "/tmp", { type: "tmpfs" });
const run = async (s) => { const r = await guest.run(["sh", "-c", s]); return (new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr)).trim(); };
const mem = await run("awk '/MemTotal/ {print $2}' /proc/meminfo"), log = await run("dmesg | grep -E 'Memory:|NR_IRQS|ENOSPC|failed with error' | head -5");
const disks = await run("ls /sys/block | grep -c vd"), irqs = await run("grep -c : /proc/interrupts");
let bound = "";
if (+extra) bound = await run(`last=$(ls /sys/block | grep vd | sort -V | tail -1); dev=$(basename $(readlink -f /sys/block/$last/device)); n=0
for i in $(seq 20); do echo $dev > /sys/bus/virtio/drivers/virtio_blk/unbind; echo $dev > /sys/bus/virtio/drivers/virtio_blk/bind; d=$(ls /sys/bus/virtio/devices/$dev/block); [ "$(dd if=/dev/$d bs=4096 count=1 2>/dev/null | wc -c)" = 4096 ] && n=$((n+1)); done; echo $n`);
console.log(`${kernel} extra=${extra} cpus=${cpus}: disks=${disks} irqs=${irqs} MemTotal=${mem} kB rebound=${bound || "-"}\n  ${log.replaceAll("\n", "\n  ")}`);
machine.close(); await machine.closed.catch(() => {}); process.exit(0);
