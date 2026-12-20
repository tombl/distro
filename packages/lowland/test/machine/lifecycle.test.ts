// SPDX-License-Identifier: MIT

// The machine's lifecycle without Linux: an inert kernel module whose boot()
// spawns one mocked worker. The test plays the kernel: it posts the
// worker's termination messages.

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine, MachinePanicError } from "../../src/machine/index.ts";
import type { MachinePlugin } from "../../src/machine/plugin.ts";
import { platform, type WorkerHandlers } from "../../src/machine/platform.ts";
import { type Device, public_handle, VirtioDevice } from "../../src/machine/virtio/device.ts";
import { serveDevice, workerDevice } from "../../src/machine/virtio/remote.ts";
import { MachineTerminationReason } from "../../src/machine/wasm.ts";
import { TestDevice } from "./virtio-fixture.ts";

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
}
// One mocked worker per boot, in boot order: the worker the kernel's first
// thread runs in, which is posted its init, not the idle ones the machine
// starts for its pool.
let kernels: Kernel[] = [];
// Every mocked worker, idle or not.
let spawned: Kernel[] = [];
platform.spawn_worker = (_name, handlers) => {
  const kernel: Kernel = { handlers, terminated: false };
  spawned.push(kernel);
  return {
    post() {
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

class RequestDevice extends VirtioDevice {
  readonly handle: Device;
  closes = 0;

  constructor() {
    super({ id: 2, queues: 0 });
    this.handle = public_handle(this, {});
  }

  protected kick() {}

  protected close() {
    this.closes += 1;
  }

  request(work: Promise<void>) {
    this.spawn(work);
  }
}

test("a guest power-off ends the machine", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1 });
  terminate(current(), MachineTerminationReason.Clean);
  assert.deepEqual(await machine.exited, { reason: "poweroff" });
  assert.equal(current().terminated, true);
  await assert.rejects(machine.nextBoot, /ended instead of rebooting: poweroff/);
  machine.kill();
  assert.deepEqual(await machine.exited, { reason: "poweroff" });
});

test("a machine starts its pool of workers before the kernel", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 2, workerPool: 3 });
  // Three idle workers, and the one the boot thread was posted to, which the
  // machine took from the pool and then replaced.
  assert.equal(kernels.length, 1);
  assert.ok(spawned.includes(current()));
  await tick();
  assert.equal(spawned.length, 4);
  terminate(current(), MachineTerminationReason.Clean);
  await machine.exited;
  assert.ok(spawned.every((worker) => worker.terminated));
});

test("workerPool 0 starts each worker as its thread needs it", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1, workerPool: 0 });
  await tick();
  assert.equal(spawned.length, 1);
  terminate(current(), MachineTerminationReason.Clean);
  await machine.exited;
});

test("a spawn takes the worker that started first", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1, workerPool: 3 });
  // The pool refills from a timer, which a setImmediate tick can beat.
  while (spawned.length < 4) await new Promise((resolve) => setTimeout(resolve, 1));
  // The boot thread took the first worker, and the pool now holds the next
  // two and the one started to replace it.
  assert.equal(current(), spawned[0]);
  assert.equal(spawned.length, 4);
  const { port1, port2 } = new MessageChannel();
  current().handlers.on_message({ type: "spawn_worker", name: "child", port: port1 });
  assert.equal(current(), spawned[1]);
  port1.close();
  port2.close();
  terminate(current(), MachineTerminationReason.Clean);
  await machine.exited;
});

test("workerPool must be a whole number", async () => {
  for (const workerPool of [-1, 1.5, Number.NaN]) {
    await assert.rejects(bootMachine({ cpus: 1, workerPool }), TypeError);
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
  const device = new RequestDevice();
  const machine = await bootMachine({ cpus: 1, plugins: [device.handle] });
  const stuck = Promise.withResolvers<void>();
  device.request(stuck.promise);
  machine.kill();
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
  const device = new RequestDevice();
  const machine = await bootMachine({ cpus: 1, plugins: [device.handle] });
  const pending = Promise.withResolvers<void>();
  device.request(pending.promise);
  terminate(current(), MachineTerminationReason.Clean);
  let ended = false;
  void machine.exited.then(() => (ended = true));
  await tick();
  assert.equal(ended, false);
  // A kill while the devices close stops waiting for them.
  machine.kill();
  assert.deepEqual(await machine.exited, { reason: "kill" });
  pending.resolve();
});

test("a device failure while powering off is a crash", { timeout: 5000 }, async () => {
  reset();
  const device = new RequestDevice();
  const machine = await bootMachine({ cpus: 1, plugins: [device.handle] });
  const failure = new Error("flush failed");
  const pending = Promise.withResolvers<void>();
  device.request(pending.promise);
  terminate(current(), MachineTerminationReason.Clean);
  pending.reject(failure);
  const exit = await machine.exited;
  assert.equal(exit.reason, "crash");
});

test("a reboot restarts the same devices", { timeout: 5000 }, async () => {
  reset();
  const calls: string[] = [];
  const device = new TestDevice({
    reset: () => calls.push("reset"),
    restart: () => calls.push("restart"),
  });
  let boots = 0;
  const plugin: MachinePlugin = {
    configure() {
      calls.push("configure");
    },
    booted() {
      boots += 1;
    },
  };
  const machine = await bootMachine({ cpus: 1, plugins: [device.handle, plugin] });
  const memory = machine.memory;
  const first = current();
  assert.equal(machine.rebooting, false);
  const rebooted = machine.nextBoot;
  terminate(current(), MachineTerminationReason.Reboot);
  assert.equal(machine.rebooting, true);
  await rebooted;
  assert.equal(machine.rebooting, false);
  assert.notEqual(machine.nextBoot, rebooted);
  assert.equal(boots, 2);
  assert.equal(kernels.length, 2);
  assert.equal(first.terminated, true);
  assert.notEqual(machine.memory, memory);
  assert.deepEqual(calls, ["configure", "reset", "restart"]);

  // The old kernel's workers are ignored.
  terminate(first, MachineTerminationReason.Clean);
  await tick();
  // Another guest-initiated reboot starts a third kernel.
  const next = machine.nextBoot;
  terminate(current(), MachineTerminationReason.Reboot);
  await next;
  assert.equal(boots, 3);
  assert.equal(kernels.length, 3);
  terminate(current(), MachineTerminationReason.Clean);
  assert.deepEqual(await machine.exited, { reason: "poweroff" });
});

test("reboot: exit ends the machine on a reboot", { timeout: 5000 }, async () => {
  reset();
  const machine = await bootMachine({ cpus: 1, reboot: "exit" });
  const next = machine.nextBoot;
  terminate(current(), MachineTerminationReason.Reboot);
  await assert.rejects(next, /ended instead of rebooting: reboot/);
  assert.deepEqual(await machine.exited, { reason: "reboot" });
});

test("a booted hook failure on a reboot is a crash", { timeout: 5000 }, async () => {
  reset();
  const failure = new Error("not again");
  let boots = 0;
  const machine = await bootMachine({
    cpus: 1,
    plugins: [
      {
        configure() {},
        booted() {
          if (boots++) throw failure;
        },
      },
    ],
  });
  terminate(current(), MachineTerminationReason.Reboot);
  assert.deepEqual(await machine.exited, { reason: "crash", error: failure });
});

test("the boot console carries every boot's early output", { timeout: 5000 }, async () => {
  reset();
  let reader!: ReadableStreamDefaultReader<Uint8Array>;
  const machine = await bootMachine({
    cpus: 1,
    plugins: [{ configure: (setup) => void (reader = setup.bootConsole.getReader()) }],
  });
  const write = (text: string) =>
    current().handlers.on_message({
      type: "boot_console_write",
      message: new TextEncoder().encode(text).buffer,
    });
  write("first boot");
  current().handlers.on_message({ type: "boot_console_close" });
  const next = machine.nextBoot;
  terminate(current(), MachineTerminationReason.Reboot);
  await next;
  write("second boot");
  const decoder = new TextDecoder();
  assert.equal(decoder.decode((await reader.read()).value), "first boot");
  assert.equal(decoder.decode((await reader.read()).value), "second boot");
  machine.kill();
  assert.equal((await reader.read()).done, true);
});

test("a reboot restarts a device served from a worker", { timeout: 5000 }, async () => {
  reset();
  const channel = new MessageChannel();
  const calls: string[] = [];
  serveDevice(
    channel.port2,
    new TestDevice({
      reset: () => calls.push("reset"),
      restart: () => calls.push("restart"),
    }).handle,
  );
  const device = await workerDevice(channel.port1);
  let boots = 0;
  const machine = await bootMachine({
    cpus: 1,
    plugins: [device, { configure() {}, booted: () => void boots++ }],
  });
  const rebooted = machine.nextBoot;
  terminate(current(), MachineTerminationReason.Reboot);
  await rebooted;
  assert.equal(boots, 2);
  assert.deepEqual(calls, ["reset", "restart"]);
  machine.kill();
  await machine.exited;
  await device.closed;
  channel.port1.close();
});

test("a reboot during a reboot's booted hooks boots again", { timeout: 5000 }, async () => {
  reset();
  let boots = 0;
  const slow = Promise.withResolvers<void>();
  const machine = await bootMachine({
    cpus: 1,
    plugins: [
      {
        configure() {},
        async booted() {
          if (++boots === 2) await slow.promise;
        },
      },
    ],
  });
  const reboot = machine.nextBoot;
  terminate(current(), MachineTerminationReason.Reboot);
  while (boots < 2) await tick();
  // The second kernel reboots while its booted hook still runs.
  terminate(current(), MachineTerminationReason.Reboot);
  slow.resolve();
  await reboot;
  assert.equal(kernels.length, 3);
  assert.equal(boots, 3);
  machine.kill();
  await machine.exited;
});
