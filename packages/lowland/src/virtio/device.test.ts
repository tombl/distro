// SPDX-License-Identifier: MIT

// Linux never sends these: a ring that breaks the rules, a device that
// finishes a request after a reset, and a device worker that fails.

import assert from "node:assert/strict";
import test from "node:test";
import { blockDevice, consoleDevice, ethernetDevice, ethernetNetwork } from "../machine/index.ts";
import { attach_devices, test_device } from "../../test/virtio.ts";
import { serveDevice, virtioDevice, workerDevice } from "./index.ts";

const turns = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Memory for one-descriptor queues, with a word for a reset to set. */
function test_memory() {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const done = 1024;
  return {
    memory,
    done,
    reset_done: () => new Int32Array(memory.buffer, done, 1)[0] === 1,
    /** Offers a buffer at `address`, in a ring of one descriptor at `ring`. */
    offer(ring: number, address: number, bytes = new Uint8Array(1), writable = true) {
      new Uint8Array(memory.buffer).set(bytes, address);
      const descriptor = new DataView(memory.buffer, ring, 16);
      descriptor.setBigUint64(0, BigInt(address), true);
      descriptor.setUint32(8, bytes.byteLength, true);
      descriptor.setUint16(12, 0, true);
      descriptor.setUint16(14, (1 << 7) | (writable ? 1 << 1 : 0), true);
      return { used: () => (descriptor.getUint16(14, true) & (1 << 15)) !== 0 };
    },
  };
}

test("a reset waits for the kick that holds guest memory, and drops what it had", async () => {
  const { memory, done, reset_done, offer } = test_memory();
  const work = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  let resets = 0;
  const reset_irq = 0;
  let interrupts = 0;
  const device = test_device(
    [
      async (_index, queue, signal) => {
        signals.push(signal);
        const [chain] = queue;
        assert(chain);
        if (signals.length === 1) await work.promise;
        chain.release(1);
      },
    ],
    () => (resets += 1),
  );
  const imports = attach_devices({
    memory,
    devices: [device],
    trigger_irq(irq) {
      if (irq !== reset_irq) interrupts += 1;
    },
    on_error(error) {
      throw error;
    },
  });

  const stale = offer(0, 64);
  imports.enable_vring(0, 0, 1, 0, 1);
  imports.notify(0, 0);
  imports.notify(0, 0);
  assert.equal(signals.length, 1);

  imports.reset(0, done, reset_irq);
  // Linux deletes each queue after resetting the device. This must remain
  // harmless even though reset already invalidated and detached the queue.
  imports.disable_vring(0, 0);
  await turns();
  assert.equal(signals[0]!.aborted, true);
  assert.equal(reset_done(), false, "the kick may still use guest memory");
  assert.equal(resets, 0);

  work.resolve();
  await turns();
  assert.equal(reset_done(), true);
  assert.equal(resets, 1);
  assert.equal(stale.used(), false, "a stale chain is not completed");
  assert.equal(interrupts, 0);
  assert.equal(signals.length, 1, "reset discarded the coalesced old kick");

  const restored = offer(128, 192);
  imports.enable_vring(0, 0, 1, 128, 2);
  imports.notify(0, 0);
  await turns();
  assert.equal(signals.length, 2);
  assert.equal(restored.used(), true);
  assert.equal(interrupts, 1);
  await device.virtio.close();
});

test("a reader that never takes the output does not hold up a reset", async () => {
  const taken: string[] = [];
  const stall = (reader: string) => {
    taken.push(reader);
    return new Promise<void>(() => {});
  };
  const network = ethernetNetwork();
  const nic = ethernetDevice(network);
  // The switch waits only for a port that it knows, so this one says its
  // address: all zeroes.
  await network.addPort(() => stall("port")).send(new Uint8Array(14));
  // After the 12-byte virtio header, a frame from another address to that one.
  const frame = new Uint8Array(12 + 14);
  frame[12 + 11] = 1;

  const output = new WritableStream({ write: () => stall("console") });
  for (const device of [consoleDevice(null, output), nic]) {
    const { memory, done, reset_done, offer } = test_memory();
    const imports = attach_devices({
      memory,
      devices: [device],
      trigger_irq() {},
      on_error(error) {
        throw error;
      },
    });
    const transmit = offer(0, 64, frame, false);
    imports.enable_vring(0, 1, 1, 0, 1);
    imports.notify(0, 1);
    await turns();
    assert.equal(transmit.used(), false, "the reader throttles the guest");
    imports.reset(0, done, 0);
    await turns();
    assert.equal(reset_done(), true);
    assert.equal(transmit.used(), false);
  }
  assert.deepEqual(taken, ["console", "port"]);
});

test("a virtqueue rejects an indirect table longer than the queue", async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  let kicked = false;
  const failure = Promise.withResolvers<unknown>();
  const device = test_device([
    (_index, queue) => {
      kicked = true;
      for (const _chain of queue);
    },
  ]);
  const imports = attach_devices({
    memory,
    devices: [device],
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
  await device.virtio.close().catch(() => {});
});

test("a config write waits for the answer of a device in a worker", async () => {
  const config = new Uint8Array(2);
  const served = virtioDevice(() => ({
    id: 1,
    queues: 0,
    config,
    kick() {},
    configWritten() {
      config[1] = config[0]! * 2;
    },
  }));
  const channel = new MessageChannel();
  serveDevice(channel.port1, served);
  const device = await workerDevice(channel.port2);
  const { memory, done } = test_memory();
  const finished = Promise.withResolvers<number>();
  const imports = attach_devices({
    memory,
    devices: [device],
    trigger_irq: finished.resolve,
    on_error: finished.reject,
  });

  const guest_config = new Uint8Array(memory.buffer, 256, config.byteLength);
  imports.setup(0, 1, guest_config.byteOffset, guest_config.byteLength);
  guest_config[0] = 21;
  imports.config_written(0, done, 7);
  assert.equal(await finished.promise, 7);
  assert.deepEqual([...guest_config], [21, 42]);
  await device.virtio.close();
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
  await assert.rejects(device.virtio.closed, /worker failed after ready/);
  await assert.rejects(device.virtio.close(), /worker failed after ready/);

  await served.virtio.close();
  channel.port1.close();
  channel.port2.close();
});
