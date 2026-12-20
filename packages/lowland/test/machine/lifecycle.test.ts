// SPDX-License-Identifier: MIT

// The machine's lifecycle without Linux: an inert kernel module whose boot()
// spawns one mocked worker. The test plays the kernel: it posts the
// worker's termination messages.

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine, MachinePanicError } from "../../src/machine/index.ts";
import { platform, type WorkerHandlers } from "../../src/machine/platform.ts";
import { type Device, public_handle, VirtioDevice } from "../../src/machine/virtio/device.ts";
import { MachineTerminationReason } from "../../src/machine/wasm.ts";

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
// One mocked worker per boot.
let kernels: Kernel[] = [];
platform.spawn_worker = (_name, handlers) => {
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
  machine.kill();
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
