// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { opfsStorage } from "../../src/browser/storage.ts";

/** An in-memory stand-in for a sync access handle that reads and writes at most 3 bytes at once. */
function access_handle(bytes: Uint8Array) {
  const calls: string[] = [];
  const handle = {
    calls,
    getSize: () => bytes.byteLength,
    read(buffer: Uint8Array, { at = 0 } = {}) {
      const source = bytes.subarray(at, at + Math.min(buffer.byteLength, 3));
      buffer.set(source);
      return source.byteLength;
    },
    write(buffer: Uint8Array, { at = 0 } = {}) {
      const n = Math.min(buffer.byteLength, 3);
      bytes.set(buffer.subarray(0, n), at);
      return n;
    },
    flush: () => void calls.push("flush"),
    close: () => void calls.push("close"),
  };
  return handle as typeof handle & FileSystemSyncAccessHandle;
}

test("reads an OPFS file read-only by default, and closes the handle it owns", async () => {
  const bytes = new Uint8Array(4096).fill(7, 1024, 1032);
  const access = access_handle(bytes);
  const storage = opfsStorage(access);
  assert.equal(storage.capacity, 4096);
  assert.equal(storage.write, undefined);
  assert.equal(storage.flush, undefined);
  const target = new Uint8Array(10);
  assert.equal(await storage.read(1022, target), 10);
  assert.deepEqual([...target], [0, 0, 7, 7, 7, 7, 7, 7, 7, 7]);
  assert.equal(await storage.read(4090, new Uint8Array(16)), 6);
  await storage.close!();
  assert.deepEqual(access.calls, ["close"]);
});

test("writes an OPFS file when writable, flushing before it closes", async () => {
  const bytes = new Uint8Array(4096);
  const access = access_handle(bytes);
  const storage = opfsStorage(access, { writable: true });
  assert.equal(await storage.write!(0, new Uint8Array(10).fill(1)), 10);
  assert.deepEqual(bytes.subarray(0, 11), new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]));
  await storage.flush!();
  await storage.close!();
  assert.deepEqual(access.calls, ["flush", "flush", "close"]);
});

test("closes an OPFS file that is not whole sectors", () => {
  const access = access_handle(new Uint8Array(4097));
  assert.throws(
    () => opfsStorage(access, { writable: true }),
    new Error("the OPFS file is not a disk image: got 4097 bytes, which is not a multiple of 512"),
  );
  assert.deepEqual(access.calls, ["close"]);
});
