// Runs a script in a machine of any size, outside the build tool's fixed four
// CPUs and capture limits, and reports what it cost.
//   node run.ts --cpus 8 --disk work.ext4 --share host=/dir,... --script FILE module [export]
// The root is the artifact the module exports, under a RAM overlay, as in the
// build tool's executor. `--disk` is a writable ext4 image mounted at /work.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { Artifact, build } from "../../packages/lowland/src/build/index.ts";
import { blockDevice, entropyDevice, fileSystemDevice } from "../../packages/lowland/src/devices/index.ts";
import { guestAgent, MountFlags } from "../../packages/lowland/src/guest/index.ts";
import { mount_overlay } from "../../packages/lowland/src/internal/overlay.ts";
import { bootMachine } from "../../packages/lowland/src/machine/index.ts";
import { diskStore, fileStorage, NodeFS } from "../../packages/lowland/src/node/index.ts";

const { values: o, positionals: [module, name = "default"] } = parseArgs({
  allowPositionals: true,
  options: {
    cpus: { type: "string", default: "4" },
    disk: { type: "string", multiple: true, default: [] },
    share: { type: "string", multiple: true, default: [] },
    script: { type: "string" },
    stats: { type: "string" },
    env: { type: "string", multiple: true, default: [] },
    timeout: { type: "string", default: "3600" },
  },
});
const store = diskStore();
let artifact = (await import(pathToFileURL(module!).href))[name];
if (!(artifact instanceof Artifact)) artifact = artifact();
const root = await (await build(artifact, { store, onProgress: (e) => {
  if (e.type === "log") process.stderr.write(e.chunk);
  else if (!(e.type === "done" && e.cached)) console.error(`[build] ${e.type} ${e.label}${e.type === "done" ? ` ${(e.ms / 1000).toFixed(1)}s` : ""}`);
} })).disk();

const agent = guestAgent();
const devices = [agent, entropyDevice(), blockDevice(root, { serial: "root" })];
for (const [i, path] of o.disk.entries())
  devices.push(blockDevice(await fileStorage(path, { writable: true }), { serial: `disk${i}` }));
for (const spec of o.share) {
  const [tag, path] = spec.split("=");
  devices.push(fileSystemDevice(new NodeFS(path!), { tag, cache: true }));
}
const cpus = Number(o.cpus);
const t0 = performance.now();
const bootConsole = process.env.CONSOLE ? new WritableStream<Uint8Array>({ write(c) { process.stderr.write(c); } }) : undefined;
const machine = await bootMachine({ cpus, devices, bootConsole, args: process.env.CONSOLE ? process.env.CONSOLE.split(" ") : [], signal: AbortSignal.timeout(Number(o.timeout) * 1000) });
machine.exited.then((exit) => { if (exit.reason !== "kill") { console.error("[machine exit]", exit); process.exitCode = 3; } });
const guest = await agent.init(machine);
await guest.fs.mkdir("/lower");
await guest.mount("/dev/disk/by-id/virtio-root", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
await mount_overlay(guest, "/system", ["/lower"], "/rw");
for (const p of ["/dev", "/proc", "/sys", "/run", "/tmp", "/build"]) await guest.fs.mkdir(`/system${p}`, { recursive: true });
await guest.mount("tmpfs", "/system/run", { type: "tmpfs", data: "mode=0755" });
await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs", data: "mode=1777" });
for (const [i] of o.disk.entries()) {
  const at = `/system/work${i || ""}`;
  await guest.fs.mkdir(at, { recursive: true });
  await guest.mount(`/dev/disk/by-id/virtio-disk${i}`, at, { type: "ext4" });
}
for (const spec of o.share) {
  const [tag] = spec.split("=");
  await guest.fs.mkdir(`/system/${tag}`, { recursive: true });
  await guest.mount(tag!, `/system/${tag}`, { type: "virtiofs" });
}
await guest.enterRoot("/system");
const boot = performance.now();

const samples: object[] = [];
const field = (text: string, key: string) => Number(new RegExp(`^${key}:\\s*(\\d+)`, "m").exec(text)?.[1] ?? 0);
let peak_rss = 0, peak_used = 0, sampling = false;
const sample = async () => {
  if (sampling) return;
  sampling = true;
  try {
    const status = readFileSync("/proc/self/status", "utf8");
    const rss = field(status, "VmRSS") / 1024;
    peak_rss = Math.max(peak_rss, rss);
    const info = await guest.fs.readTextFile("/proc/meminfo");
    const used = (field(info, "MemTotal") - field(info, "MemFree")) / 1024;
    const avail = field(info, "MemAvailable") / 1024;
    peak_used = Math.max(peak_used, used);
    const { user, system } = process.cpuUsage();
    samples.push({ t: +((performance.now() - boot) / 1000).toFixed(1), rss: Math.round(rss), kernel_used: Math.round(used), kernel_avail: Math.round(avail), cpu: +((user + system) / 1e6).toFixed(1) });
  } catch {} finally { sampling = false; }
};
// Linux without an MMU counts no process's memory, and V8 reserves each shared
// memory's 4 GiB (or less) maximum with only its current size accessible. So a
// process's memory is an accessible mapping with the rest of its reservation
// after it. The kernel's own is the first.
const memories = () => {
  const result: { start: bigint; mb: number; reserved: number }[] = [];
  let last: { start: bigint; end: bigint } | undefined;
  for (const line of readFileSync("/proc/self/maps", "latin1").split("\n")) {
    const m = /^([0-9a-f]+)-([0-9a-f]+) (....) \S+ \S+ \S+\s*(.*)$/.exec(line);
    if (!m) continue;
    const start = BigInt(`0x${m[1]}`), end = BigInt(`0x${m[2]}`);
    if (m[3]!.startsWith("---") && last && last.end === start && end - last.start >= 1n << 28n && end - last.start <= 8200n << 20n && last.end - last.start >= 1n << 20n)
      result.push({ start: end, mb: Number((last.end - last.start) >> 20n), reserved: Number((end - last.start) >> 20n) });
    last = m[3]!.startsWith("rw") ? { start: last && last.end === start ? last.start : start, end } : undefined;
  }
  return result;
};
let peak_process = 0, peak_sum = 0;
const watch = setInterval(() => {
  const now = memories().sort((a, b) => b.mb - a.mb);
  if (process.env.DUMP) console.error("[mem]", now.map((m) => `${m.start.toString(16)}:${m.mb}/${m.reserved}${m.start === kernel_start ? "K" : ""}`).join(" "));
  const users = now.filter((m) => m.start !== kernel_start);
  const top = users[0]?.mb ?? 0, sum = users.reduce((n, m) => n + m.mb, 0);
  if (top > peak_process) { peak_process = top; growth.push({ t: +((performance.now() - boot) / 1000).toFixed(1), mb: top }); }
  peak_sum = Math.max(peak_sum, sum);
  tops.push([+((performance.now() - boot) / 1000).toFixed(1), top]);
}, 500);
const growth: object[] = [], tops: [number, number][] = [];
// The kernel's memory is the largest reservation before any program runs.
const kernel_start = memories().sort((a, b) => b.mb - a.mb)[0]?.start;
const timer = setInterval(sample, 2000);

const child = await guest.spawn(["sh", "-e", "-c", readFileSync(o.script!, "utf8")], {
  cwd: "/", clearEnv: true,
  env: { PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", CORES: String(cpus), HOME: "/tmp", TZ: "UTC", LC_ALL: "C", CONFIG_SITE: "/etc/config.site",
    ...Object.fromEntries(o.env.map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)])) },
  stdio: ["null", "pipe", "stdout"],
});
for await (const chunk of child.stdout) process.stdout.write(chunk);
const status = await child.status;
clearInterval(timer);
clearInterval(watch);
await sample();
const { user, system } = process.cpuUsage();
const hwm = field(readFileSync("/proc/self/status", "utf8"), "VmHWM") / 1024;
const summary = { cpus, status, boot_s: +((boot - t0) / 1000).toFixed(2), wall_s: +((performance.now() - boot) / 1000).toFixed(1), cpu_s: +((user + system) / 1e6).toFixed(1), host_hwm_mb: Math.round(hwm), kernel_peak_used_mb: Math.round(peak_used), largest_process_mb: peak_process, processes_sum_mb: peak_sum };
console.error("[run]", JSON.stringify(summary));
if (o.stats) writeFileSync(o.stats, JSON.stringify({ summary, samples, growth, tops }));
if (o.disk.length) await guest.fs.sync();
if (o.disk.length || o.share.length) await guest.shutdown(); else await machine.close();
process.exit(status.success ? 0 : 1);
