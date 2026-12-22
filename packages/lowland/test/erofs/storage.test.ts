// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { memoryStorage } from "../../src/machine/disk.ts";
import { concatStorage } from "../../src/erofs/storage.ts";
import type { BlockStorage } from "../../src/machine/virtio/block.ts";

async function read(storage: BlockStorage, offset: number, length: number) {
  const target = new Uint8Array(length);
  assert.equal(await storage.read(offset, target), length);
  return target;
}

test("lays parts end to end as one read-only disk, each padded to whole blocks", async () => {
  const storage = memoryStorage(new Uint8Array(512).fill(3));
  const blob = new Blob([new Uint8Array(5000).fill(2)]);
  const disk = concatStorage([new Uint8Array([1, 2, 3]), blob, storage], { blockSize: 1024 });
  assert.equal(disk.capacity, 1024 + 5120 + 1024);
  assert.equal(disk.write, undefined);
  const expected = new Uint8Array(disk.capacity);
  expected.set([1, 2, 3]);
  expected.fill(2, 1024, 1024 + 5000);
  expected.fill(3, 6144, 6144 + 512);

  const all = new Uint8Array(disk.capacity + 100).fill(9);
  assert.equal(await disk.read(0, all), disk.capacity);
  assert.deepEqual(all.subarray(0, disk.capacity), expected);
  assert.deepEqual(await read(disk, 5000, 2000), expected.subarray(5000, 7000));
  const a = new Uint8Array(10).fill(9);
  const b = new Uint8Array(20).fill(9);
  assert.equal(await disk.readv!(1015, [a, b]), 30);
  assert.deepEqual([...a, ...b], [...expected.subarray(1015, 1045)]);
  assert.equal(await disk.read(disk.capacity, new Uint8Array(10)), 0);
});

test("zero-fills a part that reads short, and closes the parts it was given", async () => {
  let closed = 0;
  const short: BlockStorage = {
    capacity: 4096,
    read(_offset, target) {
      target.fill(5, 0, 100);
      return Math.min(100, target.byteLength);
    },
    close() {
      closed++;
    },
  };
  const disk = concatStorage([short, new Uint8Array(4096).fill(6)]);
  const expected = new Uint8Array(8192).fill(6);
  expected.fill(5, 0, 100);
  expected.fill(0, 100, 4096);
  assert.deepEqual(await read(disk, 0, 8192), expected);
  await disk.close!();
  assert.equal(closed, 1);
});

test("rejects block sizes that are not whole sectors, and parts that are not disks", () => {
  assert.throws(() => concatStorage([], { blockSize: 100 }), /multiple of 512/);
  assert.throws(() => concatStorage([{} as BlockStorage]), TypeError);
});
