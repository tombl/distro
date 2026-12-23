// What a program in a Lowland machine gets from each virtio device, with the
// host's kicks, interrupts and event-loop time for the same interval.
//
//   node bench/virtio/guest.ts --seed SEED.erofs [--cpus 2] [--ms 250]
//     [--rounds 5] [--json FILE] [FILTER...]
//
// SEED is the lowland/pkgs build seed, whose clang compiles guest.c once; the
// binary is kept in --cache. The package's assets/ must be in place. Filters
// such as `block-memory` or `net` run one group, in under half a minute.

import { createHash } from "node:crypto";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { guestAgent, MountFlags, type Guest } from "../../src/guest/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";
import {
  blockDevice,
  consoleDevice,
  entropyDevice,
  memoryStorage,
  networkDevice,
  type VsockConnection,
} from "../../src/devices/index.ts";
import { bootMachine, type VirtioDevice, workerDevice } from "../../src/machine/index.ts";
import { ethernetNetwork, ipv4Host, type EthernetNetwork } from "../../src/network/index.ts";
import { fileStorage } from "../../src/node/index.ts";
import { null_storage } from "./devices.ts";
import { environment, median, table } from "./stats.ts";

const { values: flags, positionals: filters } = parseArgs({
  allowPositionals: true,
  options: {
    seed: { type: "string" },
    cache: { type: "string", default: join(tmpdir(), "lowland-virtio-bench") },
    cpus: { type: "string", default: "2" },
    ms: { type: "string", default: "250" },
    rounds: { type: "string", default: "5" },
    json: { type: "string" },
  },
});
const CPUS = Number(flags.cpus);
const MS = Number(flags.ms);
const ROUNDS = Number(flags.rounds);
const DISK = 64 * 2 ** 20;
const decoder = new TextDecoder();

async function run(guest: Guest, argv: readonly string[]) {
  const { status, stdout, stderr } = await guest.run(argv);
  if (!status.success) throw new Error(`${argv.join(" ")}: ${decoder.decode(stderr)}`);
  return decoder.decode(stdout);
}

/** Compiles guest.c in a machine, unless that version is already in the cache. */
async function program() {
  const source = await readFile(new URL("./guest.c", import.meta.url));
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const path = join(flags.cache, `guest-${hash}`);
  const cached = await readFile(path).catch(() => undefined);
  if (cached) return cached;
  if (!flags.seed) throw new Error("--seed is needed to compile guest.c the first time");
  const agent = guestAgent();
  await using machine = await bootMachine({
    cpus: 2,
    devices: [
      agent,
      entropyDevice(),
      blockDevice(await fileStorage(flags.seed), { serial: "seed" }),
    ],
  });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/disk/by-id/virtio-seed", "/lower", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await mount_overlay(guest, "/system", ["/lower"], "/rw");
  for (const name of ["dev", "sys", "proc", "tmp"]) {
    await guest.fs.mkdir(`/system/${name}`, { recursive: true });
  }
  await guest.enterRoot("/system");
  await guest.fs.writeFile("/tmp/guest.c", source);
  await run(guest, ["clang", "-O2", "-Wall", "-o", "/tmp/guest", "/tmp/guest.c"]);
  const binary = await guest.fs.readFile("/tmp/guest");
  await mkdir(flags.cache, { recursive: true });
  await writeFile(path, binary);
  return binary;
}

/** What crossed the boundary between the kernel and one device. */
class Counters {
  kicks = 0;
  irqs = 0;
  /** Time from the first unanswered kick to the interrupt that follows it. */
  service_ms = 0;
  serviced = 0;
  #kicked = 0;

  kick() {
    this.kicks++;
    this.#kicked ||= performance.now();
  }
  irq() {
    this.irqs++;
    if (!this.#kicked) return;
    this.service_ms += performance.now() - this.#kicked;
    this.serviced++;
    this.#kicked = 0;
  }
  take() {
    const { kicks, irqs, service_ms, serviced } = this;
    this.kicks = this.irqs = this.service_ms = this.serviced = this.#kicked = 0;
    return { kicks, irqs, service_us: serviced ? (service_ms * 1000) / serviced : undefined };
  }
}

/** The same device, counting what crosses its transport. */
function counted<T extends VirtioDevice>(device: T, counters: Counters): T {
  const inner = device.virtio;
  const virtio: VirtioDevice["virtio"] = {
    id: inner.id,
    features: inner.features,
    config: inner.config,
    queues: inner.queues,
    closed: inner.closed,
    close: () => inner.close(),
    attach(context) {
      const connected = inner.attach({
        ...context,
        trigger_irq(irq) {
          counters.irq();
          context.trigger_irq(irq);
        },
      });
      return {
        ...connected,
        notify(vq) {
          counters.kick();
          connected.notify(vq);
        },
      };
    },
  };
  return { ...device, virtio };
}

interface Seen {
  ops: number;
  bytes: number;
  ns: number;
  p50: number;
  p99: number;
}

const rows: Record<string, unknown>[] = [];

/** Repeats one guest command and records the medians. */
async function measure(
  guest: Guest,
  group: string,
  name: string,
  counters: Counters | undefined,
  argv: readonly string[],
  before?: () => void | Promise<void>,
) {
  if (filters.length > 0 && !filters.some((filter) => `${group}/${name}`.includes(filter))) return;
  const rounds: (Seen & { utilization: number } & Partial<ReturnType<Counters["take"]>>)[] = [];
  // The first round warms up both engines' compilers and is discarded.
  for (let i = 0; i <= ROUNDS; i++) {
    await before?.();
    counters?.take();
    const loop = performance.eventLoopUtilization();
    const seen = JSON.parse(await run(guest, ["/bench/guest", ...argv])) as Seen;
    const { utilization } = performance.eventLoopUtilization(loop);
    if (i > 0) rounds.push({ ...seen, utilization, ...counters?.take() });
  }
  const of = (value: (round: (typeof rounds)[number]) => number | undefined) =>
    median(rounds.map((round) => value(round) ?? NaN));
  const rate = rounds.map((r) => (r.bytes ? (r.bytes / r.ns) * (1e9 / 2 ** 20) : NaN));
  const has_bytes = !Number.isNaN(rate[0]);
  const row = {
    group,
    name,
    ops_s: Math.round(of((r) => (r.ops / r.ns) * 1e9)),
    ...(has_bytes
      ? {
          MiB_s: median(rate),
          range: `${Math.min(...rate).toFixed(1)}-${Math.max(...rate).toFixed(1)}`,
        }
      : {}),
    // The guest clock ticks in 5 us steps, so short operations need the mean.
    mean_us: of((r) => r.ns / r.ops / 1000),
    p50_us: of((r) => r.p50 / 1000),
    p99_us: of((r) => r.p99 / 1000),
    ...(counters
      ? {
          kicks_op: of((r) => r.kicks! / r.ops),
          irqs_op: of((r) => r.irqs! / r.ops),
          service_us: of((r) => r.service_us),
        }
      : {}),
    main_busy: of((r) => r.utilization),
  };
  rows.push(row);
  console.error(JSON.stringify(row));
}

/** Boots a machine holding only the agent, the workload and `devices`. */
async function with_guest(
  devices: readonly VirtioDevice[],
  body: (
    guest: Guest,
    agent: { vsock: ReturnType<typeof guestAgent>["vsock"]; counters: Counters },
  ) => Promise<void>,
) {
  const counters = new Counters();
  const agent = guestAgent();
  await using machine = await bootMachine({
    cpus: CPUS,
    devices: [...devices, counted(agent, counters)],
  });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/bench");
  await guest.mount("tmpfs", "/bench", { type: "tmpfs" });
  await guest.fs.writeFile("/bench/guest", binary);
  await guest.fs.chmod("/bench/guest", 0o755);
  await body(guest, { vsock: agent.vsock, counters });
}

const needs = (group: string) =>
  filters.length === 0 || filters.some((f) => f.startsWith(group) || group.startsWith(f));
const binary = await program();
const ms = String(MS);

if (needs("baseline")) {
  await with_guest([], async (guest) => {
    await measure(guest, "baseline", "syscall and clock", undefined, ["syscall", ms]);
    await measure(guest, "baseline", "thread wake round trip", undefined, ["wake", ms]);
  });
}

// Block. The page cache is unavoidable: see block_thread in guest.c.

const file = join(flags.cache, "disk");
const disks: Record<string, () => Promise<{ device: VirtioDevice; done?(): Promise<unknown> }>> = {
  null: async () => ({ device: blockDevice(null_storage(), { serial: "bench" }) }),
  memory: async () => ({
    device: blockDevice(memoryStorage(new Uint8Array(DISK), { writable: true }), {
      serial: "bench",
    }),
  }),
  file: async () => {
    const handle = await open(file, "w");
    for (let i = 0; i < DISK; i += 2 ** 20) await handle.write(new Uint8Array(2 ** 20).fill(i));
    await handle.close();
    const device = blockDevice(await fileStorage(file, { writable: true }), { serial: "bench" });
    return { device, done: () => rm(file) };
  },
  worker: async () => {
    const worker = new Worker(new URL("./remote-worker.ts", import.meta.url), {
      workerData: { mode: "serve", name: "block-memory" },
    });
    return { device: await workerDevice(worker), done: () => worker.terminate() };
  },
};
for (const [backend, make] of Object.entries(disks)) {
  const group = `block-${backend}`;
  if (!needs(group)) continue;
  const { device, done } = await make();
  const counters = new Counters();
  await with_guest([counted(device, counters)], async (guest) => {
    const block = (name: string, ...argv: string[]) =>
      measure(guest, group, name, counters, ["block", "/dev/disk/by-id/virtio-bench", ...argv, ms]);
    await block("read 64 KiB, 1 thread", "read", "random", "65536", "1");
    await block("read 64 KiB, 16 threads", "read", "random", "65536", "16");
    await block("write 4 KiB, 1 thread", "write", "random", "4096", "1");
    await block("write 4 KiB, 16 threads", "write", "random", "4096", "16");
    await block("read 1 MiB, 1 thread", "read", "random", "1048576", "1");
    await block("read 1 MiB, 4 threads", "read", "random", "1048576", "4");
    await block("write 1 MiB, 1 thread", "write", "random", "1048576", "1");
    await block("read 64 KiB, readahead", "read", "sequential", "65536", "1");
    await measure(guest, group, "write 4 KiB and fsync", counters, [
      "flush",
      "/dev/disk/by-id/virtio-bench",
      ms,
    ]);
  });
  await done?.();
}

if (needs("entropy")) {
  const counters = new Counters();
  await with_guest([counted(entropyDevice(), counters)], async (guest) => {
    for (const length of [16, 4096]) {
      const argv = ["read", "/dev/hwrng", String(length), ms];
      await measure(guest, "entropy", `/dev/hwrng ${length} B`, counters, argv);
    }
  });
}

if (needs("console")) {
  const counters = new Counters();
  let received = 0;
  let ready = Promise.withResolvers<void>();
  let send!: ReadableStreamDefaultController<Uint8Array>;
  const input = new ReadableStream<Uint8Array>({ start: (controller) => void (send = controller) });
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      received += chunk.byteLength;
      if (chunk.at(-1) === "!".charCodeAt(0)) ready.resolve();
    },
  });
  await with_guest([counted(consoleDevice(input, output), counters)], async (guest) => {
    for (const length of [1, 64, 4096]) {
      const argv = ["write", "/dev/hvc0", String(length), ms];
      await measure(guest, "console", `write ${length} B`, counters, argv);
    }
    const total = 4 * 2 ** 20;
    const argv = ["drain", "/dev/hvc0", String(total)];
    await measure(guest, "console", "read 4 MiB in 4 KiB chunks", counters, argv, () => {
      ready = Promise.withResolvers();
      void ready.promise.then(() => {
        send.enqueue(new Uint8Array(1).fill(97));
        for (let i = 0; i < total; i += 4096) send.enqueue(new Uint8Array(4096).fill(97));
      });
    });
  });
  if (received === 0) throw new Error("the console produced nothing");
}

if (needs("vsock")) {
  await with_guest([], async (guest, { vsock, counters }) => {
    vsock.listen(9, async (connection) => {
      while ((await connection.read()).byteLength > 0);
    });
    vsock.listen(7, async (connection) => {
      for (;;) {
        const data = await connection.read();
        if (data.byteLength === 0) return;
        await connection.write(data);
      }
    });
    vsock.listen(19, async (connection: VsockConnection) => {
      const request = new Uint32Array((await connection.readExactly(8)).slice().buffer);
      const data = new Uint8Array(request[0]!);
      const end = performance.now() + request[1]!;
      while (performance.now() < end) await connection.write(data);
    });
    const socket = (name: string, mode: string, port: number, length: number) =>
      measure(guest, "vsock", name, counters, [mode, "vsock", "-", `${port}`, `${length}`, ms]);
    await socket("ping 1 B", "ping", 7, 1);
    await socket("ping 4 KiB", "ping", 7, 4096);
    await socket("guest to host, 4 KiB writes", "send", 9, 4096);
    await socket("guest to host, 64 KiB writes", "send", 9, 65536);
    await socket("host to guest, 4 KiB writes", "receive", 19, 4096);
    await socket("host to guest, 64 KiB writes", "receive", 19, 65536);
  });
}

/**
 * A host that answers ARP and speaks just enough UDP: port 7 echoes, port 9
 * discards, and port 19 streams what the guest asks for. It shows the NIC
 * without the JavaScript TCP/IP stack behind it.
 */
function udp_peer(network: EthernetNetwork) {
  const mac = [2, 0, 0, 0, 0, 9];
  const reply = (frame: Uint8Array) => {
    const out = frame.slice();
    out.set(frame.subarray(6, 12), 0);
    out.set(mac, 6);
    return out;
  };
  const port = network.addPort((frame) => {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const type = view.getUint16(12);
    if (type === 0x0806 && view.getUint16(20) === 1 && frame[41] === 9) {
      const out = reply(frame);
      out[21] = 2;
      out.set(mac, 22);
      out.set(frame.subarray(38, 42), 28);
      out.set(frame.subarray(22, 32), 32);
      return port.send(out);
    }
    if (type !== 0x0800 || frame[23] !== 17 || frame[33] !== 9) return;
    const service = view.getUint16(36);
    if (service === 9) return;
    // Swapping the addresses and ports leaves both checksums valid.
    const out = reply(frame);
    out.set(frame.subarray(30, 34), 26);
    out.set(frame.subarray(26, 30), 30);
    out.set(frame.subarray(36, 38), 34);
    out.set(frame.subarray(34, 36), 36);
    if (service === 7) return port.send(out);
    const length = view.getUint32(42, true);
    const end = performance.now() + view.getUint32(46, true);
    const data = new Uint8Array(42 + length);
    data.set(out.subarray(0, 42));
    const header = new DataView(data.buffer);
    header.setUint16(16, 28 + length);
    header.setUint16(38, 8 + length);
    header.setUint16(40, 0);
    header.setUint16(24, 0);
    let sum = 0;
    for (let i = 14; i < 34; i += 2) sum += header.getUint16(i);
    header.setUint16(24, ~((sum & 0xffff) + (sum >>> 16)));
    void (async () => {
      while (performance.now() < end) await port.send(data);
    })();
  });
}

if (needs("net")) {
  using network = ethernetNetwork();
  using host = ipv4Host(network, "192.0.2.1/24");
  udp_peer(network);
  using _discard = host.listenTcp(9, async ({ readable, writable }) => {
    for await (const _chunk of readable);
    await writable.close();
  });
  using _echo = host.listenTcp(7, ({ readable, writable }) => readable.pipeTo(writable));
  using _source = host.listenTcp(19, async ({ readable, writable }) => {
    const reader = readable.getReader();
    const request = new Uint32Array((await reader.read()).value!.slice(0, 8).buffer);
    const writer = writable.getWriter();
    const data = new Uint8Array(request[0]!);
    const end = performance.now() + request[1]!;
    while (performance.now() < end) await writer.write(data);
    await writer.close();
  });
  const counters = new Counters();
  const nic = {
    ...counted(networkDevice(network, { macAddress: [2, 0, 0, 0, 0, 1] }), counters),
    args: ["ip=192.0.2.2::192.0.2.1:255.255.255.0::eth0:off"],
  };
  await with_guest([nic], async (guest) => {
    const socket = (name: string, mode: string, kind: string, port: number, length: number) => {
      const address = kind === "udp" ? "192.0.2.9" : "192.0.2.1";
      const argv = [mode, kind, address, `${port}`, `${length}`, ms];
      return measure(guest, "net", name, counters, argv);
    };
    await socket("UDP ping 1 B", "ping", "udp", 7, 1);
    await socket("UDP guest to host, 1472 B", "send", "udp", 9, 1472);
    await socket("UDP host to guest, 1472 B", "receive", "udp", 19, 1472);
    await socket("TCP ping 1 B", "ping", "tcp", 7, 1);
    await socket("TCP guest to host, 64 KiB writes", "send", "tcp", 9, 65536);
    await socket("TCP host to guest, 64 KiB writes", "receive", "tcp", 19, 65536);
  });
}

const result = { environment: environment(), cpus: CPUS, ms: MS, rounds: ROUNDS, rows };
if (flags.json) await writeFile(flags.json, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ ...result.environment, cpus: CPUS }));
console.log(table(rows));
process.exit(0);
