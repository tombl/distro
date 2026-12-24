// SPDX-License-Identifier: MIT

// The machine's lifecycle without Linux: an inert kernel module whose boot()
// spawns one mocked worker. The test plays the kernel: it posts the
// worker's termination messages.

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine, MachinePanicError, virtioDevice } from "../../src/machine/index.ts";
import { platform } from "../../src/machine/platform.ts";
import { spawner, type WorkerHandlers } from "../../src/machine/spawn.ts";
import { serveDevice, workerDevice } from "../../src/virtio/remote.ts";
import { MachineTerminationReason } from "../../src/machine/wasm.ts";
import { vsockDevice } from "../../src/devices/index.ts";

const uleb = (value: number) => {
  const bytes = [];
  do {
    const byte = value & 0x7f;
    value >>>= 7;
    bytes.push(byte | (value ? 0x80 : 0));
  } while (value);
  return bytes;
};
const name = (text: string) => {
  const bytes = [...new TextEncoder().encode(text)];
  return [...uleb(bytes.length), ...bytes];
};
const section = (id: number, bytes: number[]) => [id, ...uleb(bytes.length), ...bytes];
const body = (code: number[]) => [...uleb(code.length + 1), 0, ...code];

// Imports shared memory and kernel.spawn_worker; boot() spawns one worker.
const bytes = new Uint8Array([
  ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00],
  ...section(1, [3, 0x60, 0, 0, 0x60, 1, 0x7f, 0, 0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]),
  ...section(2, [
    2,
    ...name("env"),
    ...name("memory"),
    2,
    3,
    1,
    ...uleb(65535),
    ...name("kernel"),
    ...name("spawn_worker"),
    0,
    2,
  ]),
  ...section(3, [2, 0, 1]),
  ...section(7, [2, ...name("boot"), 0, 1, ...name("trigger_irq"), 0, 2]),
  ...section(10, [
    2,
    ...body([0x41, 0, 0x41, 0, 0x41, 0, 0x41, 0, 0x41, 0, 0x10, 0, 0x1a, 0x0b]),
    ...body([0x0b]),
  ]),
  ...section(0, [...name(".linux.sections"), ...new TextEncoder().encode("{}")]),
  ...section(0, name(".linux.initramfs")),
]);
const module = await WebAssembly.compile(bytes);
platform.load_wasm = async () => ({ bytes, module });

interface Kernel {
  handlers: WorkerHandlers;
  terminated: boolean;
  /** Whether it was asked to make its kernel instance ahead of a thread. */
  prewarmed: boolean;
  /** Whether the page told it to end instead of taking another thread. */
  quit: boolean;
  /** Whether the page asked it to offer itself again without its memories. */
  released: boolean;
  /** Whether the page told it to drop the memory it kept for its next thread. */
  dropped_spare: boolean;
}
// One mocked worker per boot, in boot order: the worker the kernel's first
// thread runs in, which is posted its init, not the idle ones the machine
// starts for its pool.
let kernels: Kernel[] = [];
// Every mocked worker, idle or not.
let spawned: Kernel[] = [];
spawner.spawn_worker = (_name, handlers) => {
  const kernel: Kernel = {
    handlers,
    terminated: false,
    prewarmed: false,
    quit: false,
    released: false,
    dropped_spare: false,
  };
  spawned.push(kernel);
  return {
    post(message) {
      const { type } = message as { type: string };
      if (type === "prewarm") {
        kernel.prewarmed = true;
        return;
      }
      if (type === "quit") {
        kernel.quit = true;
        return;
      }
      if (type === "release") {
        kernel.released = true;
        return;
      }
      if (type === "drop_spare") {
        kernel.dropped_spare = true;
        return;
      }
      kernels.push(kernel);
    },
    async terminate() {
      kernel.terminated = true;
    },
  };
};

const terminate = (kernel: Kernel, reason: number) =>
  kernel.handlers.on_message({ type: "terminate_machine", reason });
const current = () => kernels.at(-1)!;

function reset() {
  kernels = [];
  spawned = [];
}

// A regression hangs rather than fails, hence the test timeouts.
const tick = () => new Promise(setImmediate);

/** A device with no queues that counts its closes and holds the work it is given. */
function request_device() {
  let request!: (work: Promise<void>) => void;
  const device = virtioDevice(({ waitUntil }) => {
    request = waitUntil;
    return { id: 2, queues: 0, kick() {}, close: () => void result.closes++ };
  });
  const result = { ...device, closes: 0, request };
  return result;
}

test("a guest power-off ends the machine", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1 });
  terminate(current(), MachineTerminationReason.Clean);
  assert.deepEqual(await machine.exited, { reason: "poweroff" });
  assert.equal(current().terminated, true);
  await machine[Symbol.asyncDispose]();
  assert.deepEqual(await machine.exited, { reason: "poweroff" });
});

test("a machine starts its pool of workers before the kernel", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 2, runtime: { workerPool: 3 } });
  // Three idle workers, and the one the boot thread was posted to, which the
  // machine took from the pool and then replaced.
  assert.equal(kernels.length, 1);
  assert.ok(spawned.includes(current()));
  await tick();
  assert.equal(spawned.length, 4);
  // Each pooled worker makes its kernel instance while it waits.
  assert.ok(spawned.every((worker) => worker.prewarmed));
  terminate(current(), MachineTerminationReason.Clean);
  await machine.exited;
  assert.ok(spawned.every((worker) => worker.terminated));
});

test("workerPool 0 starts each worker as its thread needs it", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1, runtime: { workerPool: 0 } });
  await tick();
  assert.equal(spawned.length, 1);
  assert.equal(current().prewarmed, false);
  terminate(current(), MachineTerminationReason.Clean);
  await machine.exited;
});

// What a worker posts when its thread ended, holding user memories by id.
const idle = (kernel: Kernel, ...memories: [string, number][]) =>
  kernel.handlers.on_message({ type: "worker_idle", memories, exec_handles: [], spare: null });
// The same, keeping the first of them as its spare.
const idle_with_spare = (kernel: Kernel, ...memories: [string, number][]) =>
  kernel.handlers.on_message({
    type: "worker_idle",
    memories,
    exec_handles: [],
    spare: memories[0]![0],
  });
// The current thread asks the page to start another, and the pool refills.
async function spawn(exec_in_place = false) {
  current().handlers.on_message({
    type: "spawn_worker",
    name: "thread",
    port: new MessageChannel().port1,
    exec_in_place,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return current();
}

test("a worker whose thread ended takes the next thread", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1, runtime: { workerPool: 1 } });
  const first = current();
  await spawn();
  idle(first, ["first", 0x10000]);
  assert.equal(first.quit, false);
  assert.equal(await spawn(), first);
  terminate(current(), MachineTerminationReason.Clean);
  await machine.exited;
});

test("idle workers hold a bounded total of user memories", { timeout: 5000 }, async () => {
  reset();
  const limit = platform.held_memory_limit;
  platform.held_memory_limit = { memories: 2, bytes: 0x30000 };
  try {
    const machine = await bootMachine({ cpus: 1, runtime: { workerPool: 4 } });
    const [a, b, c, d] = [current(), await spawn(), await spawn(), await spawn()];
    idle(a, ["a1", 0x10000], ["a2", 0x10000]);
    assert.equal(a.quit, false);
    // Over the memories, then over the bytes, with what a holds.
    idle(b, ["b", 0x10000]);
    assert.equal(b.released, true);
    a.handlers.on_message({ type: "worker_held", memories: [["a1", 0x20000]], spare: null });
    idle(c, ["c", 0x20000]);
    assert.equal(c.released, true);
    // What a worker held stops counting once it has ended, after taking
    // another thread.
    assert.equal(await spawn(), a);
    a.handlers.on_message({ type: "worker_exit" });
    idle(d, ["d1", 0x10000], ["d2", 0x20000]);
    assert.equal(d.quit, false);
    terminate(d, MachineTerminationReason.Clean);
    await machine.exited;
  } finally {
    platform.held_memory_limit = limit;
  }
});

test("idle workers count a memory they share once", { timeout: 5000 }, async () => {
  reset();
  const limit = platform.held_memory_limit;
  platform.held_memory_limit = { memories: 4, bytes: 0x40000 };
  try {
    const machine = await bootMachine({ cpus: 1, runtime: { workerPool: 5 } });
    const [a, b, c, d, e] = [current(), await spawn(), await spawn(), await spawn(), await spawn()];
    // The children of a shell borrow its memory, which grew in between.
    idle(a, ["shell", 0x10000], ["a", 0x10000]);
    idle(b, ["shell", 0x20000], ["b", 0x10000]);
    idle(c, ["shell", 0x10000]);
    assert.equal(a.quit, false);
    assert.equal(b.quit, false);
    assert.equal(c.quit, false);
    // It counts at its largest size.
    idle(d, ["d", 0x10000]);
    assert.equal(d.released, true);
    // And while any worker holds it.
    a.handlers.on_message({ type: "worker_held", memories: [["a", 0x10000]], spare: null });
    c.handlers.on_message({ type: "worker_held", memories: [], spare: null });
    idle(e, ["e1", 0], ["e2", 0]);
    assert.equal(e.released, true);
    // The page wants a worker that holds nothing, whatever the others hold.
    e.released = false;
    idle(e);
    assert.equal(e.released, false);
    assert.equal(await spawn(), e);
    terminate(c, MachineTerminationReason.Clean);
    await machine.exited;
  } finally {
    platform.held_memory_limit = limit;
  }
});

test(
  "idle workers drop their spares before another worker has to drop its memories",
  { timeout: 5000 },
  async () => {
    reset();
    const limit = platform.held_memory_limit;
    platform.held_memory_limit = { memories: 2, bytes: 0x30000 };
    try {
      const machine = await bootMachine({ cpus: 1, runtime: { workerPool: 4 } });
      const [a, b, c, d] = [current(), await spawn(), await spawn(), await spawn()];
      idle_with_spare(a, ["a", 0x10000]);
      idle_with_spare(b, ["b", 0x10000]);
      assert.equal(a.dropped_spare, false);
      assert.equal(b.dropped_spare, false);
      // Spares do not count against a worker, and the longest idle drop theirs
      // until they fit.
      idle_with_spare(c, ["c", 0x10000], ["c1", 0x10000]);
      assert.equal(c.quit, false);
      assert.equal(a.dropped_spare, true);
      assert.equal(b.dropped_spare, true);
      assert.equal(c.dropped_spare, false);
      // Without the spares, d holds too much.
      idle(d, ["d1", 0x10000], ["d2", 0x10000]);
      assert.equal(d.released, true);
      terminate(c, MachineTerminationReason.Clean);
      await machine.exited;
    } finally {
      platform.held_memory_limit = limit;
    }
  },
);

test("a CLONE_VM child's spare counts while it lives", { timeout: 5000 }, async () => {
  reset();
  const limit = platform.held_memory_limit;
  platform.held_memory_limit = { memories: 2, bytes: 0x30000 };
  try {
    const machine = await bootMachine({ cpus: 1, runtime: { workerPool: 2 } });
    const [a, b] = [current(), await spawn()];
    idle_with_spare(a, ["a", 0x10000]);
    // The child may exec in place in the spare, or keep it.
    assert.equal(await spawn(true), a);
    idle(b, ["b1", 0x10000], ["b2", 0x10000]);
    assert.equal(b.released, true);
    terminate(a, MachineTerminationReason.Clean);
    await machine.exited;
  } finally {
    platform.held_memory_limit = limit;
  }
});

test(
  "workers wait until the machine has not needed them for a while",
  { timeout: 5000 },
  async (t) => {
    reset();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const pass = (ms: number) => {
      now += ms;
      t.mock.timers.tick(ms);
    };
    const thread = () => {
      current().handlers.on_message({
        type: "spawn_worker",
        name: "thread",
        port: new MessageChannel().port1,
        exec_in_place: false,
      });
      t.mock.timers.tick(0);
      return current();
    };
    const machine = await bootMachine({ cpus: 1, runtime: { workerPool: 1 } });
    const burst = [current(), ...Array.from({ length: 5 }, thread)];
    const waiting = () => burst.filter((worker) => !worker.quit).length;
    for (const worker of burst) idle(worker);
    assert.equal(waiting(), 6);
    // The machine needs three of them now and then: those stay, and the
    // pool's one that is ready beside them.
    for (let i = 0; i < 4; i++) {
      pass(2500);
      const busy = [thread(), thread(), thread()];
      pass(2500);
      for (const worker of busy) idle(worker);
    }
    assert.equal(waiting(), 4);
    // Once it needs none, only the quiet pool stays.
    for (let i = 0; i < 4; i++) pass(5000);
    assert.equal(spawned.filter((worker) => !worker.quit).length, 1);
    t.mock.timers.reset();
    terminate(current(), MachineTerminationReason.Clean);
    await machine.exited;
  },
);

test("workerPool must be a whole number", async () => {
  for (const workerPool of [-1, 1.5, Number.NaN]) {
    await assert.rejects(bootMachine({ cpus: 1, runtime: { workerPool } }), TypeError);
  }
});

test("a panic is a crash", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1 });
  terminate(current(), MachineTerminationReason.Panic);
  const exit = await machine.exited;
  assert.equal(exit.reason, "crash");
  assert.ok(exit.reason === "crash" && exit.error instanceof MachinePanicError);
});

test("disposing a raw machine kills it without asking the guest", { timeout: 5000 }, async () => {
  reset();
  let exited;
  {
    await using machine = await bootMachine({ cpus: 1 });
    assert.equal("shutdown" in machine, false);
    assert.equal("reboot" in machine, false);
    exited = machine.exited;
  }
  assert.deepEqual(await exited, { reason: "kill" });
  assert.equal(current().terminated, true);
});

test("kill does not wait for a request stuck in host storage", { timeout: 5000 }, async () => {
  reset();
  const device = request_device();
  const machine = await bootMachine({ cpus: 1, devices: [device] });
  const stuck = Promise.withResolvers<void>();
  device.request(stuck.promise);
  await machine[Symbol.asyncDispose]();
  assert.deepEqual(await machine.exited, { reason: "kill" });
  assert.equal(device.closes, 0);
  // A request that fails after the kill changes nothing.
  stuck.reject(new Error("late storage failure"));
  await tick();
  assert.equal(device.closes, 1);
  assert.deepEqual(await machine.exited, { reason: "kill" });
});

test("a power-off waits for the devices to close", { timeout: 5000 }, async () => {
  reset();
  const device = request_device();
  const machine = await bootMachine({ cpus: 1, devices: [device] });
  const pending = Promise.withResolvers<void>();
  device.request(pending.promise);
  terminate(current(), MachineTerminationReason.Clean);
  let ended = false;
  void machine.exited.then(() => (ended = true));
  await tick();
  assert.equal(ended, false);
  // A kill while the devices close stops waiting for them.
  await machine[Symbol.asyncDispose]();
  assert.deepEqual(await machine.exited, { reason: "kill" });
  pending.resolve();
});

test("a device failure while powering off is a crash", { timeout: 5000 }, async () => {
  reset();
  const device = request_device();
  const machine = await bootMachine({ cpus: 1, devices: [device] });
  const failure = new Error("flush failed");
  const pending = Promise.withResolvers<void>();
  device.request(pending.promise);
  terminate(current(), MachineTerminationReason.Clean);
  pending.reject(failure);
  const exit = await machine.exited;
  assert.equal(exit.reason, "crash");
});

test("a reboot exits once, draining the same way as poweroff", { timeout: 5000 }, async () => {
  reset();
  const device = request_device();
  const machine = await bootMachine({ cpus: 1, devices: [device] });
  const work = Promise.withResolvers<void>();
  device.request(work.promise);
  terminate(current(), MachineTerminationReason.Reboot);
  await tick();
  assert.equal(current().terminated, true);
  assert.equal(device.closes, 0);
  terminate(current(), MachineTerminationReason.Panic);
  work.resolve();
  assert.deepEqual(await machine.exited, { reason: "reboot" });
  assert.equal(device.closes, 1);
  assert.equal(kernels.length, 1);
});

test(
  "reboot waits for a remote transport, leaving its port to the caller",
  { timeout: 5000 },
  async () => {
    reset();
    let closes = 0;
    const channel = new MessageChannel();
    try {
      serveDevice(
        channel.port2,
        virtioDevice(() => ({
          id: 4,
          queues: 1,
          kick() {},
          close() {
            closes++;
          },
        })),
      );
      const device = await workerDevice(channel.port1);
      const machine = await bootMachine({ cpus: 1, devices: [device] });
      terminate(current(), MachineTerminationReason.Reboot);
      assert.deepEqual(await machine.exited, { reason: "reboot" });
      assert.equal(closes, 1);
      await device.virtio.closed;
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  },
);

test(
  "a failed reboot flush is a crash, even with another device stuck",
  { timeout: 5000 },
  async () => {
    reset();
    const failure = new Error("flush failed");
    const stuck = request_device();
    const work = Promise.withResolvers<void>();
    stuck.request(work.promise);
    const device = virtioDevice(() => ({
      id: 4,
      queues: 1,
      kick() {},
      close() {
        throw failure;
      },
    }));
    const machine = await bootMachine({ cpus: 1, devices: [stuck, device] });
    terminate(current(), MachineTerminationReason.Reboot);
    assert.deepEqual(await machine.exited, { reason: "crash", error: failure });
    await assert.rejects(device.virtio.closed, failure);
    work.resolve();
    await stuck.virtio.closed;
  },
);

test(
  "an abort interrupts startup even with a stalled archive and cleanup",
  { timeout: 5000 },
  async () => {
    reset();
    const controller = new AbortController();
    const device = request_device();
    const work = Promise.withResolvers<void>();
    device.request(work.promise);
    const archive = Promise.withResolvers<Uint8Array>();
    const output = new WritableStream<Uint8Array>();
    const boot = bootMachine({
      cpus: 1,
      devices: [device],
      bootConsole: output,
      initramfs: [archive.promise],
      signal: controller.signal,
    });
    const reason = new Error("cancelled");
    controller.abort(reason);
    await assert.rejects(boot, reason);
    assert.equal(output.locked, false);
    archive.resolve(new Uint8Array());
    await tick();
    assert.equal(spawned.length, 0);
    work.resolve();
    await device.virtio.closed;
    assert.equal(device.closes, 1);
  },
);

test("abort before and after startup releases all hardware", async () => {
  const first = request_device();
  await assert.rejects(bootMachine({ cpus: 1, signal: AbortSignal.abort(), devices: [first] }), {
    name: "AbortError",
  });
  assert.equal(first.closes, 1);
  const controller = new AbortController();
  const machine = await bootMachine({ cpus: 1, signal: controller.signal });
  controller.abort();
  assert.deepEqual(await machine.exited, { reason: "kill" });
});

test("an override is loaded separately and cannot poison the bundled kernel", async (t) => {
  await using bundled = await bootMachine({ cpus: 1 });
  const kernel = new URL("file:///custom.wasm");
  const load = t.mock.method(platform, "load_wasm", async (url: URL) => {
    assert.equal(url, kernel);
    throw new Error("bad kernel");
  });
  const device = request_device();
  await assert.rejects(bootMachine({ cpus: 1, kernel, devices: [device] }), /bad kernel/);
  assert.equal(device.closes, 1);
  await using machine = await bootMachine({ cpus: 1 });
  assert.equal(load.mock.callCount(), 1);
});

test("the boot console releases its writer without closing the output", async () => {
  const chunks: Uint8Array[] = [];
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(chunk);
    },
  });
  await using machine = await bootMachine({ cpus: 1, bootConsole: output });
  const write = () =>
    current().handlers.on_message({ type: "boot_console_write", message: Uint8Array.of(1).buffer });
  write();
  current().handlers.on_message({ type: "boot_console_close" });
  write();
  assert.equal(output.locked, false);
  const writer = output.getWriter();
  await writer.write(Uint8Array.of(2));
  assert.deepEqual(chunks, [Uint8Array.of(1), Uint8Array.of(2)]);
});

test("worker errors during message handling crash the machine", async () => {
  const machine = await bootMachine({ cpus: 1 });
  current().handlers.on_message({ type: "unknown" });
  assert.equal((await machine.exited).reason, "crash");
  assert.equal(current().terminated, true);
});

test("copies of records cannot steal a live transport from a machine", async () => {
  const device = vsockDevice();
  await using machine = await bootMachine({ cpus: 1, devices: [device] });
  const other = request_device();
  await assert.rejects(
    bootMachine({ cpus: 1, devices: [{ ...device }, other] }),
    /already belongs/,
  );
  assert.equal(other.closes, 1);
  device.listen(2000, () => {}).close();
});

test("a served device belongs to its endpoint before the client connects", async () => {
  const channel = new MessageChannel();
  try {
    const disk = request_device();
    serveDevice(channel.port1, disk);
    await assert.rejects(bootMachine({ cpus: 1, devices: [disk] }), /already belongs/);
    assert.equal(disk.closes, 0);
    const remote = await workerDevice(channel.port2);
    await remote.virtio.close();
    assert.equal(disk.closes, 1);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});
