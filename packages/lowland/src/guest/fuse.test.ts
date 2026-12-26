import assert from "node:assert/strict";
import test from "node:test";
import { I32LE, Struct, U32LE, U64LE } from "../bytes/index.ts";
import { bootMachine } from "../machine/index.ts";
import { pattern_bytes } from "../../test/helpers.ts";
import { E, NR, O, S_IF, SystemError } from "./abi.ts";
import { connect_session } from "./agent.ts";
import { create_guest_client } from "./client.ts";
import { guestAgent } from "./index.ts";
import { type GuestFd, openat, read, syscall, write } from "./syscalls.ts";

// From include/uapi/linux/fuse.h.
const Op = {
  LOOKUP: 1,
  FORGET: 2,
  GETATTR: 3,
  SETATTR: 4,
  OPEN: 14,
  READ: 15,
  WRITE: 16,
  RELEASE: 18,
  FLUSH: 25,
  INIT: 26,
};
class InHeader extends Struct({
  len: U32LE,
  opcode: U32LE,
  unique: U64LE,
  nodeid: U64LE,
  uid: U32LE,
  gid: U32LE,
  pid: U32LE,
  extensions: U32LE,
}) {}
class OutHeader extends Struct({ len: U32LE, error: I32LE, unique: U64LE }) {}
/** How `fuse_read_in` and `fuse_write_in` start. Both have 40 bytes. */
class Transfer extends Struct({ fh: U64LE, offset: U64LE, size: U32LE }) {}

const FOPEN_DIRECT_IO = 1;

const ROOT = 1n;
const FILE = 2n;
const MAX_WRITE = 64 * 1024;
/** Room for the largest request, which is a write with its headers. */
const REQUEST = MAX_WRITE + 4096;

/** A file system that has one file, served from here through the agent. */
class OneFile {
  contents = new Uint8Array();
  /** The size of each read and write. */
  readonly transfers: number[] = [];
  /** What to answer an open with. */
  open_flags = 0;
  /** Runs before each read is answered. */
  before_read = async () => {};
  readonly device: GuestFd;

  constructor(device: GuestFd) {
    this.device = device;
  }

  /** Answers one request after another, until the file system is unmounted. */
  async serve() {
    for (;;) {
      let request;
      try {
        request = await read(this.device, REQUEST);
      } catch (error) {
        if (error instanceof SystemError && error.code === "ENODEV") return;
        throw error;
      }
      const header = new InHeader(request);
      assert.equal(header.len, request.byteLength);
      if (header.opcode === Op.FORGET) continue;
      const body = await this.#answer(header, request.subarray(InHeader.size));
      const reply = new Uint8Array(OutHeader.size + (body?.byteLength ?? 0));
      Object.assign(new OutHeader(reply), {
        len: reply.byteLength,
        error: body ? 0 : -E.NOSYS,
        unique: header.unique,
      });
      if (body) reply.set(body, OutHeader.size);
      try {
        assert.equal(await write(this.device, reply), reply.byteLength);
      } catch (error) {
        // Unmounting doesn't wait for the answer to RELEASE, so it may come too late.
        const late = error instanceof SystemError && error.code === "ENOENT";
        if (!late || header.opcode !== Op.RELEASE) throw error;
      }
    }
  }

  async #answer({ opcode, nodeid }: InHeader, body: Uint8Array): Promise<Uint8Array | undefined> {
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    switch (opcode) {
      case Op.INIT: {
        // Version 7.31, whose fuse_init_out has 64 bytes.
        const out = new DataView(new ArrayBuffer(64));
        out.setUint32(0, 7, true);
        out.setUint32(4, 31, true);
        out.setUint32(20, MAX_WRITE, true);
        return new Uint8Array(out.buffer);
      }
      case Op.LOOKUP: {
        const out = new Uint8Array(40 + 88);
        new DataView(out.buffer).setBigUint64(0, FILE, true);
        out.set(this.#attributes(FILE), 40);
        return out;
      }
      case Op.SETATTR:
        // The test only ever changes the size.
        this.#resize(Number(view.getBigUint64(16, true)));
      // fall through
      case Op.GETATTR: {
        const out = new Uint8Array(16 + 88);
        out.set(this.#attributes(nodeid), 16);
        return out;
      }
      case Op.OPEN: {
        const out = new Uint8Array(16);
        new DataView(out.buffer).setUint32(8, this.open_flags, true);
        return out;
      }
      case Op.READ: {
        const { offset, size } = new Transfer(body);
        await this.before_read();
        const data = this.contents.slice(Number(offset), Number(offset) + size);
        this.transfers.push(data.byteLength);
        return data;
      }
      case Op.WRITE: {
        const { offset, size } = new Transfer(body);
        this.#resize(Math.max(this.contents.byteLength, Number(offset) + size));
        this.contents.set(body.subarray(40, 40 + size), Number(offset));
        this.transfers.push(size);
        const out = new Uint8Array(8);
        new DataView(out.buffer).setUint32(0, size, true);
        return out;
      }
      case Op.FLUSH:
      case Op.RELEASE:
        return new Uint8Array();
    }
  }

  #resize(size: number) {
    const contents = new Uint8Array(size);
    contents.set(this.contents.subarray(0, size));
    this.contents = contents;
  }

  /** A `fuse_attr`. */
  #attributes(node: bigint) {
    const out = new DataView(new ArrayBuffer(88));
    out.setBigUint64(0, node, true);
    out.setBigUint64(8, node === FILE ? BigInt(this.contents.byteLength) : 0n, true);
    out.setUint32(60, node === ROOT ? S_IF.DIR | 0o755 : S_IF.REG | 0o644, true);
    out.setUint32(64, 1, true);
    return new Uint8Array(out.buffer);
  }
}

function options({ fd }: GuestFd) {
  return `fd=${fd},rootmode=40000,user_id=0,group_id=0,max_read=${MAX_WRITE}`;
}

// No program in the test system serves files with FUSE, so the agent makes the calls.
test("a program serves a file system with FUSE", async (t) => {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, plugins: [agent] });
  try {
    const session = await connect_session(agent.vsock, t.signal);
    const { fs, mount, unmount } = create_guest_client(session);
    await fs.mkdir("/mnt");
    const device = await openat(session, "/dev/fuse", O.RDWR, 0);
    await mount("test", "/mnt", { type: "fuse", data: options(device) });

    await t.test("but not into memory it doesn't have", async () => {
      const failed = await openat(session, "/dev/fuse", O.RDWR, 0);
      await fs.mkdir("/failed");
      await mount("test", "/failed", { type: "fuse", data: options(failed) });
      const outside = 0xf000_0000;
      await assert.rejects(syscall(session, NR.read, failed, outside, REQUEST), { code: "EFAULT" });
      await unmount("/failed");
      await failed.close();
    });

    const files = new OneFile(device);
    const served = Promise.all([files.serve(), files.serve()]);
    // If serving fails, so does this, instead of waiting for an answer.
    await Promise.race([served, fs.stat("/mnt")]);

    await t.test("whose files are larger than one request", async () => {
      const contents = pattern_bytes(300_001);
      await fs.writeFile("/mnt/file", contents);
      assert.deepEqual(files.contents, contents);
      assert.ok(files.transfers.length > 1, "there was one write");
      files.transfers.length = 0;
      assert.deepEqual(await fs.readFile("/mnt/file"), contents);
      assert.ok(files.transfers.length > 1, "there was one read");
    });

    await t.test("and whose files bypass the page cache", async () => {
      files.open_flags = FOPEN_DIRECT_IO;
      files.transfers.length = 0;
      const contents = pattern_bytes(100_001);
      const parts = [MAX_WRITE, contents.byteLength - MAX_WRITE];

      const output = await openat(session, "/mnt/file", O.WRONLY | O.TRUNC, 0);
      assert.equal(await write(output, contents), contents.byteLength);
      assert.deepEqual(files.contents, contents);
      assert.deepEqual(files.transfers.splice(0), parts);
      await output.close();

      const input = await openat(session, "/mnt/file", O.RDONLY, 0);
      assert.deepEqual(await read(input, contents.byteLength), contents);
      assert.deepEqual(files.transfers.splice(0), parts);
      assert.equal((await read(input, 1)).byteLength, 0);
      await input.close();
      files.open_flags = 0;
    });

    await t.test("and answers one request while it works on another", async () => {
      const reading = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      files.before_read = () => {
        reading.resolve();
        return answer.promise;
      };
      const contents = fs.readFile("/mnt/file");
      await reading.promise;
      assert.equal((await fs.stat("/mnt/file")).size, files.contents.byteLength);
      answer.resolve();
      assert.deepEqual(await contents, files.contents);
    });

    await unmount("/mnt");
    await served;
    await device.close();
  } finally {
    machine.close();
    await machine.closed;
  }
});
