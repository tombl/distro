// What the host half of virtio costs on its own: no kernel, no guest. A
// simulated driver keeps a packed ring full and the device answers it.
//
//   node bench/virtio/core.ts [--json FILE] [--ms 100] [--rounds 7] [FILTER...]

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { consoleDevice } from "../../src/machine/virtio/console.ts";
import type { ConnectedVirtioDevice, VirtioDevice } from "../../src/machine/virtio/device.ts";
import { networkDevice } from "../../src/machine/virtio/net.ts";
import { PackedVirtqueue, publish_virtqueue_completion } from "../../src/machine/virtio/queue.ts";
import { workerDevice } from "../../src/machine/virtio/remote.ts";
import { vsockDevice, type VsockConnection } from "../../src/machine/virtio/vsock.ts";
import { ethernetNetwork } from "../../src/network/index.ts";
import { device, type DeviceName } from "./devices.ts";
import { Arena, DriverRing, type Segment } from "./ring.ts";
import { environment, median, quantile, table } from "./stats.ts";

const { values: flags, positionals: filters } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: "string" },
    ms: { type: "string", default: "100" },
    rounds: { type: "string", default: "7" },
  },
});
const ROUND_MS = Number(flags.ms);
const ROUNDS = Number(flags.rounds);

interface Row {
  group: string;
  name: string;
  depth: number;
  /** Median of the rounds, with their range. */
  ns_per_op: number;
  min: number;
  max: number;
  MiB_s?: number;
  /** Interrupts per completed operation. */
  irq_per_op?: number;
}
const rows: Row[] = [];

const wanted = (group: string, name: string) =>
  filters.length === 0 || filters.some((filter) => `${group}/${name}`.includes(filter));

/** Runs `step`, which returns operations done, for several timed rounds after a warmup. */
async function measure(
  group: string,
  name: string,
  { depth = 1, bytes = 0, irqs }: { depth?: number; bytes?: number; irqs?: () => number },
  step: () => number | Promise<number>,
) {
  const round = async (ms: number) => {
    let ops = 0;
    const before = irqs?.() ?? 0;
    const start = performance.now();
    let elapsed: number;
    do {
      // Awaiting a number costs a microtask, which the synchronous cases must not pay.
      for (let i = 0; i < 16; i++) {
        const done = step();
        ops += typeof done === "number" ? done : await done;
      }
      elapsed = performance.now() - start;
    } while (elapsed < ms);
    return { ns: (elapsed * 1e6) / ops, irq: ((irqs?.() ?? 0) - before) / ops };
  };
  await round(ROUND_MS);
  const rounds = [];
  for (let i = 0; i < ROUNDS; i++) rounds.push(await round(ROUND_MS));
  const ns = rounds.map((r) => r.ns);
  const ns_per_op = median(ns);
  rows.push({
    group,
    name,
    depth,
    ns_per_op,
    min: Math.min(...ns),
    max: Math.max(...ns),
    ...(bytes ? { MiB_s: (bytes / ns_per_op) * (1e9 / 2 ** 20) } : {}),
    ...(irqs ? { irq_per_op: median(rounds.map((r) => r.irq)) } : {}),
  });
  console.error(`${group}/${name} depth ${depth}: ${ns_per_op.toFixed(0)} ns`);
}

const segment = (arena: Arena, length: number, writable: boolean): Segment => ({
  address: arena.alloc(length),
  length,
  writable,
});

/** A block request as Linux lays it out. */
function block_request(
  arena: Arena,
  { write, bytes, segments = 1 }: { write: boolean; bytes: number; segments?: number },
) {
  const header = segment(arena, 16, false);
  new DataView(arena.memory.buffer).setUint32(header.address, write ? 1 : 0, true);
  const data = Array.from({ length: segments }, () => {
    // Leave a gap, so that the device cannot merge the segments into one run.
    const piece = segment(arena, bytes / segments, !write);
    arena.alloc(64);
    return piece;
  });
  return [header, ...data, segment(arena, 1, true)];
}

// Queue traversal alone.

for (const [name, bytes, segments, views] of [
  ["1 segment 64 B, copied", 64, 1, false],
  ["block 4 KiB, copied", 4096, 1, false],
  ["block 4 KiB, views", 4096, 1, true],
  ["block 512 KiB in 128, copied", 524288, 128, false],
  ["block 512 KiB in 128, views", 524288, 128, true],
] as const) {
  for (const depth of [1, 64]) {
    if (!wanted("queue", name)) continue;
    const arena = new Arena();
    const ring = new DriverRing(arena);
    const chain =
      bytes === 64
        ? [segment(arena, 64, false)]
        : block_request(arena, { write: true, bytes, segments });
    const queue = new PackedVirtqueue(
      arena.memory,
      ring.size,
      ring.address,
      (completion) => publish_virtqueue_completion(arena.memory, completion),
      () => true,
      views,
    );
    await measure("queue", name, { depth }, () => {
      for (let i = 0; i < depth; i++) ring.submit(chain);
      for (const taken of queue) taken.release(0);
      return ring.reap();
    });
  }
}
if (wanted("queue", "simulated driver alone")) {
  const arena = new Arena();
  const ring = new DriverRing(arena);
  const chain = [segment(arena, 64, false)];
  await measure("queue", "simulated driver alone", { depth: 64 }, () => {
    for (let i = 0; i < 64; i++) ring.submit(chain);
    ring.complete_all(64);
    return ring.reap();
  });
}

// Whole devices: notify, kick, completion, interrupt.

interface Bench {
  arena: Arena;
  ring(vq: number, size?: number): DriverRing;
  connected: ConnectedVirtioDevice;
  irqs(): number;
  /** Resolves at the next interrupt. One waiter at a time. */
  interrupt(): Promise<void>;
}

function attach({ virtio }: VirtioDevice): Bench {
  const arena = new Arena();
  let irqs = 0;
  let wake: (() => void) | undefined;
  const connected = virtio.attach({
    memory: arena.memory,
    trigger_irq() {
      irqs++;
      const resolve = wake;
      wake = undefined;
      resolve?.();
    },
    on_error(error) {
      throw error;
    },
  });
  connected.set_features(virtio.features);
  connected.setup(1, arena.alloc(256), 256);
  return {
    arena,
    connected,
    ring(vq, size = 256) {
      const ring = new DriverRing(arena, size);
      connected.enable_queue(vq, ring.size, ring.address, 2 + vq);
      return ring;
    },
    irqs: () => irqs,
    interrupt: () => new Promise((resolve) => (wake = resolve)),
  };
}

/** Submits `depth` chains with one kick, then waits for all of them. */
function closed_loop(bench: Bench, ring: DriverRing, chain: readonly Segment[], depth: number) {
  return async () => {
    for (let i = 0; i < depth; i++) ring.submit(chain);
    const interrupted = bench.interrupt();
    bench.connected.notify(0);
    let done = ring.reap();
    if (done === depth) return done;
    await interrupted;
    done += ring.reap();
    while (done < depth) {
      await bench.interrupt();
      done += ring.reap();
    }
    return done;
  };
}

const requests: Record<DeviceName, Record<string, (arena: Arena) => Segment[]>> = {
  noop: { "64 B": (arena) => [segment(arena, 64, false)] },
  "block-null": {
    "read 4 KiB": (arena) => block_request(arena, { write: false, bytes: 4096 }),
    "read 512 KiB in 128": (arena) =>
      block_request(arena, { write: false, bytes: 524288, segments: 128 }),
  },
  "block-memory": {
    "read 4 KiB": (arena) => block_request(arena, { write: false, bytes: 4096 }),
    "write 4 KiB": (arena) => block_request(arena, { write: true, bytes: 4096 }),
    "read 512 KiB in 128": (arena) =>
      block_request(arena, { write: false, bytes: 524288, segments: 128 }),
  },
  entropy: {
    "64 B": (arena) => [segment(arena, 64, true)],
    "4 KiB": (arena) => [segment(arena, 4096, true)],
  },
};
const payload = (chain: readonly Segment[]) =>
  chain.length === 1 ? chain[0]!.length : chain.slice(1, -1).reduce((n, s) => n + s.length, 0);

for (const [name, shapes] of Object.entries(requests) as [
  DeviceName,
  (typeof requests)[DeviceName],
][]) {
  for (const [shape, make] of Object.entries(shapes)) {
    for (const where of ["main", "worker"] as const) {
      if (!wanted(where, `${name} ${shape}`)) continue;
      const worker =
        where === "worker"
          ? new Worker(new URL("./remote-worker.ts", import.meta.url), {
              workerData: { mode: "serve", name },
            })
          : undefined;
      const target = worker ? await workerDevice(worker) : device(name);
      const bench = attach(target);
      const ring = bench.ring(0);
      const chain = make(bench.arena);
      for (const depth of [1, 32]) {
        await measure(
          where,
          `${name} ${shape}`,
          { depth, bytes: payload(chain), irqs: bench.irqs },
          closed_loop(bench, ring, chain, depth),
        );
      }
      await target.virtio.close();
      await worker?.terminate();
    }
  }
}

// Devices that exchange data with host objects.

const HEADER = 12;

for (const bytes of [64, 4096]) {
  if (!wanted("main", `console transmit ${bytes} B`)) continue;
  const target = consoleDevice(null, new WritableStream({ write() {} }));
  const bench = attach(target);
  bench.ring(0);
  const ring = bench.ring(1);
  const chain = [segment(bench.arena, bytes, false)];
  for (const depth of [1, 32]) {
    const step = async () => {
      for (let i = 0; i < depth; i++) ring.submit(chain);
      let done = 0;
      const first = bench.interrupt();
      bench.connected.notify(1);
      await first;
      done += ring.reap();
      while (done < depth) {
        await bench.interrupt();
        done += ring.reap();
      }
      return done;
    };
    await measure("main", `console transmit ${bytes} B`, { depth, bytes, irqs: bench.irqs }, step);
  }
  await target.virtio.close();
}

for (const direction of ["transmit", "receive"] as const) {
  if (!wanted("main", `net ${direction} 1514 B`)) continue;
  using network = ethernetNetwork();
  const target = networkDevice(network, { macAddress: [2, 0, 0, 0, 0, 1] });
  const frame = new Uint8Array(1514);
  frame.set([2, 0, 0, 0, 0, 2, 2, 0, 0, 0, 0, 1, 8, 0]);
  const peer = network.addPort(() => {});
  // Teach the switch both addresses, so that no frame is flooded.
  const from_peer = frame.slice();
  from_peer.set([2, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 2]);
  await peer.send(from_peer);
  const bench = attach(target);
  const rx = bench.ring(0);
  const tx = bench.ring(1);
  const buffer = segment(bench.arena, HEADER + 1514, direction === "receive");
  if (direction === "transmit") {
    new Uint8Array(bench.arena.memory.buffer).set(frame, buffer.address + HEADER);
    for (const depth of [1, 32]) {
      await measure(
        "main",
        "net transmit 1514 B",
        { depth, bytes: 1514, irqs: bench.irqs },
        async () => {
          for (let i = 0; i < depth; i++) tx.submit([buffer], false);
          let done = 0;
          const first = bench.interrupt();
          bench.connected.notify(1);
          await first;
          done += tx.reap();
          while (done < depth) {
            await bench.interrupt();
            done += tx.reap();
          }
          return done;
        },
      );
    }
  } else {
    // The learning frame above and one from the NIC, so unicast is direct.
    const nic = network.addPort(() => {});
    void nic;
    for (let i = 0; i < 128; i++) rx.submit([buffer], false);
    bench.connected.notify(0);
    await new Promise(setImmediate);
    rx.reap();
    for (const depth of [1, 16]) {
      await measure(
        "main",
        "net receive 1514 B",
        { depth, bytes: 1514, irqs: bench.irqs },
        async () => {
          for (let i = 0; i < depth; i++) rx.submit([buffer], false);
          bench.connected.notify(0);
          let done = 0;
          for (let i = 0; i < depth; i++) void peer.send(from_peer);
          while (done < depth) {
            await bench.interrupt();
            done += rx.reap();
          }
          return done;
        },
      );
    }
  }
  await target.virtio.close();
}

/** Opens a connection from the simulated guest and returns the host's end. */
async function vsock_connection(bench: Bench, target: ReturnType<typeof vsockDevice>) {
  const accepted = Promise.withResolvers<VsockConnection>();
  const finished = Promise.withResolvers<void>();
  target.listen(5000, (connection) => {
    accepted.resolve(connection);
    return finished.promise;
  });
  const rx = bench.ring(0);
  const tx = bench.ring(1);
  bench.ring(2);
  const receive = segment(bench.arena, 4096, true);
  const packet = (op: number, length: number) => {
    const chain = [segment(bench.arena, 44, false)];
    const view = new DataView(bench.arena.memory.buffer, chain[0]!.address);
    view.setBigUint64(0, 3n, true);
    view.setBigUint64(8, 2n, true);
    view.setUint32(16, 1234, true);
    view.setUint32(20, 5000, true);
    view.setUint32(24, length, true);
    view.setUint16(28, 1, true);
    view.setUint16(30, op, true);
    // An endless credit window: the peer never makes the host wait.
    view.setUint32(36, 0x7fffffff, true);
    if (length > 0) chain.push(segment(bench.arena, length, false));
    return { chain, view };
  };
  for (let i = 0; i < 128; i++) rx.submit([receive], false);
  bench.connected.notify(0);
  tx.submit(packet(1, 0).chain, false);
  bench.connected.notify(1);
  const connection = await accepted.promise;
  await new Promise(setImmediate);
  tx.reap();
  return { rx, tx, receive, packet, connection, finish: finished.resolve };
}

for (const bytes of [64, 4096, 65536]) {
  if (!wanted("main", `vsock guest to host ${bytes} B`)) continue;
  const target = vsockDevice();
  const bench = attach(target);
  const { rx, tx, receive, packet, connection, finish } = await vsock_connection(bench, target);
  const { chain } = packet(5, bytes);
  for (const depth of [1, 32]) {
    await measure(
      "main",
      `vsock guest to host ${bytes} B`,
      { depth, bytes, irqs: bench.irqs },
      async () => {
        for (let i = 0; i < depth; i++) tx.submit(chain);
        bench.connected.notify(1);
        for (let got = 0; got < depth * bytes;) got += (await connection.read()).byteLength;
        let done = tx.reap();
        while (done < depth) {
          await bench.interrupt();
          done += tx.reap();
        }
        // Credit updates come back on the receive queue.
        for (let n = rx.reap(); n > 0; n--) rx.submit([receive], false);
        return done;
      },
    );
  }
  finish();
  await target.virtio.close();
}

for (const bytes of [64, 2048, 65536]) {
  if (!wanted("main", `vsock host to guest ${bytes} B`)) continue;
  const target = vsockDevice();
  const bench = attach(target);
  const { rx, tx, receive, packet, connection, finish } = await vsock_connection(bench, target);
  const credit = packet(6, 0);
  const data = new Uint8Array(bytes);
  let received = 0;
  await measure("main", `vsock host to guest ${bytes} B`, { bytes, irqs: bench.irqs }, async () => {
    await connection.write(data);
    const reaped = rx.reap();
    for (let i = 0; i < reaped; i++) rx.submit([receive], false);
    bench.connected.notify(0);
    received = (received + bytes) >>> 0;
    // Grant credit the way Linux does, a fraction of the window at a time.
    if (received % (64 * 1024) === 0) {
      credit.view.setUint32(40, received, true);
      tx.submit(credit.chain, false);
      bench.connected.notify(1);
      await Promise.resolve();
      tx.reap();
    }
    return 1;
  });
  finish();
  await target.virtio.close();
}

// Floors that no device implementation can go below.

if (wanted("floor", "worker message round trip")) {
  const worker = new Worker(new URL("./remote-worker.ts", import.meta.url), {
    workerData: { mode: "echo" },
  });
  let resolve = () => {};
  worker.on("message", () => resolve());
  await measure("floor", "worker message round trip", {}, async () => {
    const answered = new Promise<void>((done) => (resolve = done));
    worker.postMessage(0);
    await answered;
    return 1;
  });
  await worker.terminate();
}

if (wanted("floor", "vCPU round trip")) {
  const worker = new Worker(new URL("./remote-worker.ts", import.meta.url), {
    workerData: { mode: "park" },
  });
  const words = new Int32Array(new SharedArrayBuffer(4));
  const rounds = 50_000;
  const samples = await new Promise<Float64Array>((resolve) => {
    worker.on("message", (value) => {
      if (value !== 0) return resolve(value);
      Atomics.add(words, 0, 1);
      Atomics.notify(words, 0);
    });
    worker.postMessage({ words, rounds });
  });
  const ns = Array.from(samples.subarray(rounds / 10), (ms) => ms * 1e6);
  rows.push({
    group: "floor",
    name: "vCPU round trip: postMessage, Atomics.notify (range is p5 to p95)",
    depth: 1,
    ns_per_op: median(ns),
    min: quantile(ns, 0.05),
    max: quantile(ns, 0.95),
  });
  await worker.terminate();
}

const result = { environment: environment(), round_ms: ROUND_MS, rounds: ROUNDS, rows };
if (flags.json) writeFileSync(flags.json, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result.environment));
console.log(table(rows));
process.exit(0);
