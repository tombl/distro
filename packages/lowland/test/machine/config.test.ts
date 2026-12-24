// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { boot_inputs } from "../../src/machine/config.ts";
import { VirtioBus } from "../../src/machine/bus.ts";
import { bootMachine, virtioDevice } from "../../src/machine/index.ts";
import { consoleDevice, entropyDevice, vsockDevice } from "../../src/devices/index.ts";

test("record contributions precede machine options in order, with aligned archives", async () => {
  const device = entropyDevice();
  const inputs = boot_inputs({
    cpus: 1,
    devices: [
      { ...device, args: ["one"], initramfs: [Promise.resolve(Uint8Array.of(1, 2, 3, 4, 5))] },
      { args: ["two", "three"], initramfs: [Uint8Array.of(0, 6, 7).subarray(1)] },
    ],
    args: ["four"],
    initramfs: [Uint8Array.of(8, 9)],
  });
  assert.equal(inputs.args, "console=hvc0 one two three four");
  assert.deepEqual(await inputs.initramfs, Uint8Array.of(1, 2, 3, 4, 5, 0, 0, 0, 6, 7, 0, 0, 8, 9));
  await device.virtio.close();
});

test("empty and oversized initramfs", async () => {
  const empty = boot_inputs({ cpus: 1 });
  assert.equal((await empty.initramfs).byteLength, 0);
  const huge = { byteLength: 2 ** 30 } as Uint8Array;
  await assert.rejects(
    boot_inputs({ cpus: 1, initramfs: [huge, new Uint8Array(1)] }).initramfs,
    RangeError,
  );
});

test("invalid CPU counts close supplied devices", async () => {
  for (const cpus of [0, -1, 1.5, NaN, Infinity, 65, 2 ** 32]) {
    const device = entropyDevice();
    await assert.rejects(bootMachine({ cpus, devices: [device] }), /cpus/);
    await device.virtio.closed;
  }
});

test("a failed archive releases every transport and preserves the boot error", async () => {
  const failure = new Error("bad archive");
  const output = new WritableStream<Uint8Array>();
  const first = virtioDevice(() => ({
    id: 1,
    queues: 2,
    kick() {},
    close() {
      throw new Error("cleanup");
    },
  }));
  const last = entropyDevice();
  await assert.rejects(
    bootMachine({
      cpus: 1,
      devices: [first, { initramfs: [Promise.reject(failure)] }, last],
      bootConsole: output,
    }),
    failure,
  );
  assert.equal(output.locked, false);
  await assert.rejects(first.virtio.closed, /cleanup/);
  await last.virtio.closed;
});

test("duplicate transports and two distinct vsocks are rejected before boot", async () => {
  const device = vsockDevice();
  await assert.rejects(
    bootMachine({ cpus: 1, devices: [device, { ...device }] }),
    /already belongs/,
  );
  await device.virtio.closed;
  const devices = [vsockDevice(), vsockDevice()];
  await assert.rejects(bootMachine({ cpus: 1, devices }), /only one virtio-vsock/);
  await Promise.all(devices.map(({ virtio }) => virtio.closed));
});

test("a third-party driver works in guest memory and cannot publish after reset or close", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const descriptor = new DataView(memory.buffer);
  let complete!: () => void;
  let resets = 0;
  let closes = 0;
  const device = virtioDevice(() => ({
    id: 4,
    queues: 1,
    kick(index, queue) {
      assert.equal(index, 0);
      const [chain] = queue;
      assert.ok(chain);
      const [buffer] = chain;
      assert.ok(buffer?.writable);
      assert.equal(buffer.array.buffer, memory.buffer);
      buffer.array[0] = 42;
      complete = () => chain.release(1);
    },
    reset() {
      resets++;
    },
    close() {
      closes++;
    },
  }));

  const bus = new VirtioBus([device]);
  const irqs: number[] = [];
  const imports = bus.attach({
    memory,
    trigger_irq(irq) {
      irqs.push(irq);
    },
    on_error(error) {
      throw error;
    },
  });
  const available = (1 << 7) | (1 << 1);
  const kick = () => {
    descriptor.setBigUint64(0, 64n, true);
    descriptor.setUint32(8, 1, true);
    descriptor.setUint16(14, available, true);
    imports.enable_vring(0, 0, 1, 0, 132, 136, 5);
    imports.notify(0, 0);
  };

  kick();
  imports.reset(0, 128, 9);
  complete();
  await new Promise(setImmediate);
  assert.equal(descriptor.getUint16(14, true), available);
  assert.equal(descriptor.getInt32(128, true), 1);
  assert.equal(resets, 1);
  assert.equal(closes, 0);

  kick();
  complete();
  await new Promise(setImmediate);
  assert.equal(descriptor.getUint8(64), 42);
  assert.notEqual(descriptor.getUint16(14, true), available);
  assert.deepEqual(irqs, [9, 5]);

  kick();
  await bus.close();
  complete();
  await new Promise(setImmediate);
  assert.equal(descriptor.getUint16(14, true), available);
  assert.deepEqual(irqs, [9, 5]);
  assert.equal(closes, 1);
});

test("a failed boot releases console stream locks", async () => {
  const input = new ReadableStream<Uint8Array>();
  const output = new WritableStream<Uint8Array>();
  const tty = consoleDevice(input, output);
  await assert.rejects(bootMachine({ cpus: 0, devices: [tty] }), /cpus/);
  await tty.virtio.closed;
  assert.equal(input.locked, false);
  assert.equal(output.locked, false);
});
