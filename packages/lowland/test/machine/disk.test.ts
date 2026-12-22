// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { blobStorage, memoryStorage } from "../../src/machine/disk.ts";
import type { BlockStorage } from "../../src/machine/virtio/block.ts";

function disk(size = 4096) {
  const bytes = new Uint8Array(size);
  bytes.fill(7, 1024, 1032);
  return bytes;
}

async function read(storage: BlockStorage, offset: number, length: number) {
  const target = new Uint8Array(length);
  assert.equal(await storage.read(offset, target), length);
  return target;
}

test("serves bytes read-only by default", async () => {
  const storage = memoryStorage(disk());
  assert.equal(storage.capacity, 4096);
  assert.equal(storage.write, undefined);
  assert.equal(storage.flush, undefined);
  assert.deepEqual(await read(storage, 1024, 8), new Uint8Array(8).fill(7));
  assert.equal(memoryStorage(disk(), { writable: false }).write, undefined);
});

test("writes bytes in place when writable, up to the end of the disk", async () => {
  const bytes = disk();
  const storage = memoryStorage(bytes, { writable: true });
  assert.equal(await storage.write!(0, new Uint8Array([1, 2])), 2);
  assert.deepEqual(bytes.subarray(0, 2), new Uint8Array([1, 2]));
  assert.equal(await storage.write!(4095, new Uint8Array([3, 4])), 1);
  assert.equal(bytes[4095], 3);
  assert.equal(await storage.write!(4097, new Uint8Array([1])), 0);
  await storage.flush!();
});

test("reads a blob a range at a time, without reading the whole blob", async () => {
  const bytes = disk(1 << 20);
  // Slices are plain blobs, so only reading the whole blob counts.
  let whole = 0;
  const blob = new (class extends Blob {
    override arrayBuffer() {
      whole++;
      return super.arrayBuffer();
    }
  })([bytes]);
  const storage = blobStorage(blob);
  assert.equal(storage.capacity, 1 << 20);
  assert.equal(storage.write, undefined);
  assert.deepEqual(await read(storage, 1020, 16), bytes.subarray(1020, 1036));
  assert.equal(whole, 0);
  // Past the end reads short.
  assert.equal(await storage.read((1 << 20) - 4, new Uint8Array(16)), 4);
});

test("rejects disks that are not whole sectors", () => {
  assert.throws(
    () => memoryStorage(disk(4097)),
    new Error("the byte array is not a disk image: got 4097 bytes, which is not a multiple of 512"),
  );
  assert.throws(
    () => blobStorage(new Blob(["<html>"], { type: "text/html" })),
    new Error("the blob is not a disk image: got 6 bytes, which is not a multiple of 512"),
  );
});
