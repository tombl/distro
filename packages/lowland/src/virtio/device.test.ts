// SPDX-License-Identifier: MIT

// Linux never sends these: a ring that breaks the rules, a device that
// finishes a request after a reset, and a device worker that fails.

import assert from "node:assert/strict";
import test from "node:test";
import { blockDevice } from "../devices/block.ts";
import { attach_devices, close_device, TestDevice } from "../../test/virtio.ts";
import { serveDevice, workerDevice } from "../devices/remote.ts";

test("virtio reset invalidates stale chains and pending notifications", async () => {
  const reset_memory = new WebAssembly.Memory({
    initial: 1,
    maximum: 1,
    shared: true,
  });
  const work = Promise.withResolvers<void>();
  let notifications = 0;
  let resets = 0;
  let interrupts = 0;
  let complete_stale_chain!: () => void;
  const device = new TestDevice(
    [
      async (queue) => {
        notifications += 1;
        const [chain] = queue;
        assert(chain);
        if (notifications === 1) {
          const [buffer] = chain;
          assert(buffer?.writable);
          complete_stale_chain = () => {
            buffer.array[0] = 0xaa;
            chain.release(1);
          };
          await work.promise;
        } else {
          chain.release(1);
        }
      },
    ],
    () => (resets += 1),
  );
  const imports = attach_devices({
    memory: reset_memory,
    devices: [device.handle],
    trigger_irq() {
      interrupts += 1;
    },
    on_error(error) {
      throw error;
    },
  });
  const queue_descriptor = (ring: number, address: number) => {
    const descriptor = new DataView(reset_memory.buffer, ring, 16);
    descriptor.setBigUint64(0, BigInt(address), true);
    descriptor.setUint32(8, 1, true);
    descriptor.setUint16(12, 0, true);
    descriptor.setUint16(14, (1 << 7) | (1 << 1), true);
    return descriptor;
  };

  const stale_descriptor = queue_descriptor(0, 64);
  imports.enable_vring(0, 0, 1, 0, 1);
  imports.notify(0, 0);
  imports.notify(0, 0);
  assert.equal(notifications, 1);

  imports.reset(0, 0, 0);
  assert.equal(resets, 1);
  // Linux deletes each queue after resetting the device. This must remain
  // harmless even though reset already invalidated and detached the queue.
  imports.disable_vring(0, 0);
  complete_stale_chain();
  await Promise.resolve();
  assert.equal(new Uint8Array(reset_memory.buffer, 64, 1)[0], 0);
  assert.equal(stale_descriptor.getUint32(8, true), 1);
  assert.equal(stale_descriptor.getUint16(14, true), (1 << 7) | (1 << 1));
  assert.equal(interrupts, 0);

  work.resolve();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(notifications, 1, "reset discarded the coalesced old kick");

  const restored_descriptor = queue_descriptor(128, 192);
  imports.enable_vring(0, 0, 1, 128, 2);
  imports.notify(0, 0);
  for (let i = 0; i < 10; i++) {
    if (restored_descriptor.getUint16(14, true) & (1 << 15)) break;
    await Promise.resolve();
  }
  assert.equal(notifications, 2);
  assert.equal(restored_descriptor.getUint32(8, true), 1);
  assert.notEqual(restored_descriptor.getUint16(14, true) & (1 << 15), 0);
  await Promise.resolve();
  assert.equal(interrupts, 1);
});

test("a virtqueue rejects an indirect table longer than the queue", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  let kicked = false;
  const failure = Promise.withResolvers<unknown>();
  const device = new TestDevice([
    (queue) => {
      kicked = true;
      for (const _chain of queue);
    },
  ]);
  const imports = attach_devices({
    memory,
    devices: [device.handle],
    trigger_irq() {},
    on_error: failure.resolve,
  });
  // One ring entry pointing at a two-entry indirect table.
  const descriptor = new DataView(memory.buffer, 0, 16);
  descriptor.setBigUint64(0, 0x100n, true);
  descriptor.setUint32(8, 2 * 16, true);
  descriptor.setUint16(14, (1 << 7) | (1 << 2), true);
  imports.enable_vring(0, 0, 1, 0, 1);
  imports.notify(0, 0);
  assert.match(String(await failure.promise), /malformed indirect buffer/);
  assert(kicked);
  await close_device(device.handle).catch(() => {});
});

test("a worker-device failure after ready is observed before attachment", async () => {
  const served = blockDevice({
    capacity: 512,
    read: (_offset, target) => target.byteLength,
  });
  const channel = new MessageChannel();
  serveDevice(channel.port1, served);
  const device = await workerDevice(channel.port2);

  channel.port1.postMessage({
    type: "error",
    error: { name: "Error", message: "worker failed after ready" },
  });
  await assert.rejects(device.closed, /worker failed after ready/);
  await assert.rejects(close_device(device), /worker failed after ready/);

  await close_device(served);
  channel.port1.close();
  channel.port2.close();
});
