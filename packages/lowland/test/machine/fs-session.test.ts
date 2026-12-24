// SPDX-License-Identifier: MIT

// A virtio-fs device outlives the guest's FUSE sessions: a reset or the
// guest's DESTROY releases what that session left open, and only the
// device's close destroys the filesystem.

import assert from "node:assert/strict";
import test from "node:test";
import { fileSystemDevice } from "../../src/devices/index.ts";
import { queue_layout } from "./virtio-fixture.ts";
import type { ConnectedVirtioDevice } from "../../src/virtio/device.ts";

const FUSE_OPEN = 14;
const FUSE_DESTROY = 38;

const new_memory = () => new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });

/** Makes one request on the root node, on the request queue, as the guest would. */
async function request(
  connection: ConnectedVirtioDevice,
  memory: WebAssembly.Memory,
  opcode: number,
) {
  const length = opcode === FUSE_OPEN ? 48 : 40;
  const header = new DataView(memory.buffer, 0x100, length);
  header.setUint32(0, length, true);
  header.setUint32(4, opcode, true);
  header.setBigUint64(8, 1n, true);
  header.setBigUint64(16, 1n, true);
  const ring = new DataView(memory.buffer, 0, 32);
  for (const [index, address, size, flags] of [
    [0, 0x100, length, 1],
    [1, 0x200, 256, 1 << 1],
  ] as const) {
    ring.setBigUint64(index * 16, BigInt(address), true);
    ring.setUint32(index * 16 + 8, size, true);
    ring.setUint16(index * 16 + 14, (1 << 7) | flags, true);
  }
  connection.enable_queue(1, queue_layout(memory, 2), 1);
  connection.notify(1);
  while (!(ring.getUint16(14, true) & (1 << 15))) await new Promise(setImmediate);
  assert.equal(new DataView(memory.buffer, 0x200).getInt32(4, true), 0);
}

test("a reset or DESTROY ends the session, and close destroys", async () => {
  const counts = { opened: 0, released: 0, destroyed: 0 };
  const { virtio: device } = fileSystemDevice(
    {
      root: {},
      lookup() {},
      getattr: () => ({ mode: 0o100644, size: 0n }),
      open() {
        counts.opened++;
        return {};
      },
      release() {
        counts.released++;
      },
      destroy() {
        counts.destroyed++;
      },
    },
    { tag: "session" },
  );
  const memory = new_memory();
  // A driver reset sends no DESTROY.
  const connection = device.attach({
    memory,
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
  });
  await request(connection, memory, FUSE_OPEN);
  await connection.reset();
  assert.deepEqual(counts, { opened: 1, released: 1, destroyed: 0 });

  // An unmount ends the session. The guest can mount the device again.
  await request(connection, memory, FUSE_OPEN);
  await request(connection, memory, FUSE_DESTROY);
  assert.deepEqual(counts, { opened: 2, released: 2, destroyed: 0 });
  await connection.reset();

  await request(connection, memory, FUSE_OPEN);
  await device.close();
  assert.deepEqual(counts, { opened: 3, released: 3, destroyed: 1 });
});

test("a close while a reset ends the session waits for it", async () => {
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const { virtio: device } = fileSystemDevice(
    {
      root: {},
      lookup() {},
      getattr: () => ({ mode: 0o100644, size: 0n }),
      open: () => ({}),
      async release() {
        events.push("release");
        await release.promise;
        events.push("released");
      },
      destroy() {
        events.push("destroy");
      },
    },
    { tag: "concurrent" },
  );
  const memory = new_memory();
  const connection = device.attach({
    memory,
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
  });
  await request(connection, memory, FUSE_OPEN);
  // A reboot's session end is releasing the handle when the device closes.
  const resetting = connection.reset();
  await new Promise(setImmediate);
  const closed = device.close();
  await new Promise(setImmediate);
  assert.deepEqual(events, ["release"]);
  release.resolve();
  await Promise.all([resetting, closed]);
  assert.deepEqual(events, ["release", "released", "destroy"]);
});
