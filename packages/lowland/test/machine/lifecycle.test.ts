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
  ...section(0, [
    ...name(".linux.sections"),
    ...new TextEncoder().encode('{"memory_pages":[1,65535]}'),
  ]),
  ...section(0, name(".linux.initramfs")),
]);
const module = await WebAssembly.compile(bytes);
platform.load_wasm = async () => module;

interface Kernel {
  handlers: WorkerHandlers;
  terminated: boolean;
}
// One mocked worker per boot, in boot order.
let kernels: Kernel[] = [];
spawner.spawn_worker = (_name, handlers) => {
  const kernel: Kernel = { handlers, terminated: false };
  kernels.push(kernel);
  return {
    post() {},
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
    assert.equal(kernels.length, 0);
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
