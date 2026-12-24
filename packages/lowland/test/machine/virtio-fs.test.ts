// SPDX-License-Identifier: MIT

// The virtio-fs device's replies, for requests a guest could make that the
// guest tests cannot control: reply sizes, buffer layouts and offsets.

import assert from "node:assert/strict";
import test from "node:test";
import { type FS, fileSystemDevice } from "../../src/devices/index.ts";
import { queue_layout } from "./virtio-fixture.ts";

const FUSE_OPEN = 14;
const FUSE_READ = 15;
const FUSE_OPENDIR = 27;
const FUSE_READDIR = 28;

interface Node {
  name: string;
  mode: number;
}

/** A guest that makes one request at a time, with reply buffers of its choosing. */
function client(filesystem: FS<Node, object>) {
  const { virtio } = fileSystemDevice(filesystem, { tag: "test" });
  const memory = new WebAssembly.Memory({ initial: 4, maximum: 4, shared: true });
  const connection = virtio.attach({
    memory,
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
  });
  return async (opcode: number, body: ArrayBuffer, replies: readonly number[]) => {
    const ring = new DataView(memory.buffer, 0, 256);
    let descriptors = 0;
    let next = ring.byteLength;
    const count = 2 + replies.length;
    function buffer(length: number, writable: boolean) {
      const array = new Uint8Array(memory.buffer, next, length).fill(0);
      const at = descriptors++ * 16;
      ring.setBigUint64(at, BigInt(next), true);
      ring.setUint32(at + 8, length, true);
      const more = descriptors < count ? 1 : 0;
      ring.setUint16(at + 14, (1 << 7) | more | (writable ? 1 << 1 : 0), true);
      next += length + 16;
      return array;
    }
    // Linux puts the header and the arguments in separate descriptors.
    const header = buffer(40, false);
    const view = new DataView(memory.buffer, header.byteOffset, header.byteLength);
    view.setUint32(0, 40 + body.byteLength, true);
    view.setUint32(4, opcode, true);
    view.setBigUint64(8, 7n, true);
    view.setBigUint64(16, 1n, true);
    buffer(body.byteLength, false).set(new Uint8Array(body));
    const writable = replies.map((size) => buffer(size, true));
    connection.enable_queue(1, queue_layout(memory, count), 1);
    connection.notify(1);
    while (!(ring.getUint16(14, true) & (1 << 15))) await new Promise(setImmediate);
    const written = ring.getUint32(8, true);
    const reply = Buffer.concat(writable).subarray(0, written);
    assert.equal(reply.readUInt32LE(0), written);
    assert.equal(reply.readBigUInt64LE(8), 7n);
    return { error: reply.readInt32LE(4), payload: reply.subarray(16) };
  };
}

function open_body(flags = 0) {
  const body = new DataView(new ArrayBuffer(8));
  body.setUint32(0, flags, true);
  return body.buffer;
}

function read_body(fh: bigint, offset: number, size: number) {
  const body = new DataView(new ArrayBuffer(40));
  body.setBigUint64(0, fh, true);
  body.setBigUint64(8, BigInt(offset), true);
  body.setUint32(16, size, true);
  return body.buffer;
}

function parse_dirents(payload: Buffer) {
  const entries: { name: string; off: number; type: number }[] = [];
  for (let at = 0; at < payload.length;) {
    const length = payload.readUInt32LE(at + 16);
    entries.push({
      name: payload.toString("utf8", at + 24, at + 24 + length),
      off: Number(payload.readBigUInt64LE(at + 8)),
      type: payload.readUInt32LE(at + 20),
    });
    at += (24 + length + 7) & ~7;
  }
  return entries;
}

test("a listing resumes from any entry without reading the directory again", async () => {
  const children = Array.from({ length: 50 }, (_, i) => ({
    name: `entry-${"é".repeat(i % 9)}-${i}`,
    mode: i % 3 === 0 ? 0o040755 : 0o100644,
  }));
  let readdirs = 0;
  let getattrs = 0;
  const call = client({
    root: { name: "", mode: 0o040755 },
    lookup() {},
    getattr: ({ mode }) => (getattrs++, { mode, size: 0n }),
    opendir: () => ({}),
    readdir() {
      readdirs++;
      // Only some entries come with their type.
      return children.map((node, i) => ({
        name: node.name,
        node,
        mode: i % 2 ? node.mode : undefined,
      }));
    },
  });
  const fh = (await call(FUSE_OPENDIR, open_body(), [16, 16])).payload.readBigUInt64LE(0);
  const read = async (offset: number, size: number) =>
    parse_dirents((await call(FUSE_READDIR, read_body(fh, offset, size), [16, size])).payload);

  const all = await read(0, 65536);
  assert.deepEqual(
    all.map(({ name }) => name),
    [".", "..", ...children.map(({ name }) => name)],
  );
  assert.deepEqual(
    all.map(({ off }) => off),
    all.map((_, i) => i + 1),
  );
  assert.deepEqual(
    all.map(({ type }) => type),
    [4, 4, ...children.map(({ mode }) => (mode === 0o040755 ? 4 : 8))],
  );
  // A guest rereads from the last entry its program had room for.
  for (let i = 0; i < all.length; i++) assert.deepEqual(await read(i, 65536), all.slice(i));
  assert.equal(readdirs, 2, "offset 0 reads the directory afresh");
  assert.equal(getattrs, 50);

  const paged: typeof all = [];
  for (let page; (page = await read(paged.length, 100)).length > 0;) paged.push(...page);
  assert.deepEqual(paged, all);
  assert.deepEqual(await read(all.length, 65536), []);
  assert.deepEqual(await read(1000, 65536), []);
});

test("a reply crosses the guest's buffers wherever they split it", async () => {
  const data = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
  const call = client({
    root: { name: "", mode: 0o100644 },
    lookup() {},
    getattr: ({ mode }) => ({ mode, size: 0n }),
    open: () => ({}),
    read: (_node, _handle, offset, length) =>
      data.subarray(Number(offset), Number(offset) + length),
  });
  const fh = (await call(FUSE_OPEN, open_body(), [32])).payload.readBigUInt64LE(0);
  for (const buffers of [[1016], [16, 1000], [7, 0, 9, 400, 1, 599], [20, 996], [16, 4096]]) {
    const { error, payload } = await call(FUSE_READ, read_body(fh, 0, 1000), buffers);
    assert.equal(error, 0);
    assert.deepEqual(new Uint8Array(payload), data, `buffers of ${buffers}`);
  }
  assert.equal((await call(FUSE_READ, read_body(fh, 1000, 1000), [16, 1000])).payload.length, 0);
});

test("a read longer than the guest asked for is an error", async () => {
  const call = client({
    root: { name: "", mode: 0o100644 },
    lookup() {},
    getattr: ({ mode }) => ({ mode, size: 0n }),
    open: () => ({}),
    read: () => new Uint8Array(200),
  });
  const fh = (await call(FUSE_OPEN, open_body(), [32])).payload.readBigUInt64LE(0);
  assert.equal((await call(FUSE_READ, read_body(fh, 0, 100), [16, 4096])).error, -5);
});
