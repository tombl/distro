// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { fileStorage } from "../../src/node/storage.ts";

function disk(size = 4096) {
  const bytes = new Uint8Array(size);
  bytes.fill(7, 1024, 1032);
  return bytes;
}

async function scratch(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "lowland-storage-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function disk_file(t: TestContext, bytes = disk()) {
  const path = join(await scratch(t), "disk.img");
  await writeFile(path, bytes);
  return path;
}

// Linux lists a process's open files in /proc/self/fd.
const open_files = async () => (await readdir("/proc/self/fd")).length;

test("opens a path read-only by default, and closes it with the storage", async (t) => {
  const path = await disk_file(t);
  const before = await open_files();
  const storage = await fileStorage(path);
  assert.equal(storage.capacity, 4096);
  assert.equal(storage.write, undefined);
  assert.equal(storage.flush, undefined);
  const target = new Uint8Array(8);
  assert.equal(await storage.read(1024, target), 8);
  assert.deepEqual(target, new Uint8Array(8).fill(7));
  assert.equal(await storage.read(4090, new Uint8Array(16)), 6);
  await storage.close!();
  assert.equal(await open_files(), before);
});

test("writes a path opened writable, and syncs it on flush", async (t) => {
  const path = await disk_file(t);
  const before = await open_files();
  const storage = await fileStorage(pathToFileURL(path), { writable: true });
  assert.equal(await storage.write!(0, new Uint8Array([5])), 1);
  await storage.flush!();
  await storage.close!();
  assert.equal(await open_files(), before);
  assert.equal((await readFile(path))[0], 5);
});

test("rejects a path that is not whole sectors without leaking it", async (t) => {
  const path = await disk_file(t, disk(4097));
  const before = await open_files();
  for (let i = 0; i < 10; i++) {
    await assert.rejects(
      fileStorage(path),
      new Error(`${path} is not a disk image: got 4097 bytes, which is not a multiple of 512`),
    );
  }
  await assert.rejects(fileStorage(pathToFileURL(path)), new RegExp(`^Error: ${path} is not`));
  assert.equal(await open_files(), before);
});

test("borrows a file handle, leaving it open", async (t) => {
  const path = await disk_file(t);
  await using handle = await open(path, "r+");
  const read_only = await fileStorage(handle);
  assert.equal(read_only.write, undefined);
  assert.equal(read_only.close, undefined);
  const writable = await fileStorage(handle, { writable: true });
  assert.equal(await writable.write!(512, new Uint8Array([9])), 1);
  await writable.flush!();
  assert.equal(writable.close, undefined);
  assert.equal((await handle.stat()).size, 4096);
  assert.equal((await readFile(path))[512], 9);

  await using partial = await open(await disk_file(t, disk(4097)), "r");
  await assert.rejects(
    fileStorage(partial),
    /^Error: the file handle is not a disk image: got 4097 bytes/,
  );
  // Still open: the caller owns it.
  assert.equal((await partial.stat()).size, 4097);
});

test("retries short reads and writes", async () => {
  const bytes = disk();
  const handle = {
    async read(buffer: Uint8Array, offset: number, length: number, position: number) {
      const source = bytes.subarray(position, position + Math.min(length, 3));
      buffer.set(source, offset);
      return { bytesRead: source.byteLength };
    },
    async write(buffer: Uint8Array, offset: number, length: number, position: number) {
      const n = Math.min(length, 3);
      bytes.set(buffer.subarray(offset, offset + n), position);
      return { bytesWritten: n };
    },
    async stat() {
      return { size: bytes.byteLength };
    },
    async datasync() {},
  };
  const storage = await fileStorage(handle as never, { writable: true });
  const target = new Uint8Array(10);
  assert.equal(await storage.read(1022, target), 10);
  assert.deepEqual([...target], [0, 0, 7, 7, 7, 7, 7, 7, 7, 7]);
  assert.equal(await storage.write!(0, new Uint8Array(10).fill(1)), 10);
  assert.deepEqual(bytes.subarray(0, 11), new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]));
});
