// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { attach_devices } from "../../test/virtio.ts";
import { guestAgent } from "../guest/index.ts";
import { bootMachine } from "../machine/index.ts";
import { serveDevice, workerDevice } from "../virtio/index.ts";
import { blockDevice, type BlockStorage } from "./block.ts";

const MIB = 1024 * 1024;

function memory_storage(bytes: Uint8Array): BlockStorage {
  return {
    capacity: bytes.byteLength,
    read(offset, target) {
      target.set(bytes.subarray(offset, offset + target.byteLength));
      return target.byteLength;
    },
    write(offset, data) {
      bytes.set(data, offset);
      return data.byteLength;
    },
    flush() {},
  };
}

/** The system disk is vda, so a test's own disk is vdb. */
async function dd(guest: TestGuest, ...args: string[]) {
  const { status, stderr } = await guest.run(["dd", ...args]);
  return { success: status.success, stderr: new TextDecoder().decode(stderr) };
}

guest_test("a disk keeps what the guest writes", async (t, fixture) => {
  const local = new Uint8Array(4 * MIB);
  const remote = new Uint8Array(4 * MIB);
  const channel = new MessageChannel();
  t.after(() => {
    channel.port1.close();
    channel.port2.close();
  });
  serveDevice(channel.port1, blockDevice(memory_storage(remote)));
  const guest = await fixture.spawn([
    blockDevice(memory_storage(local)),
    await workerDevice(channel.port2),
  ]);

  const random = "dd if=/dev/urandom of=/tmp/data bs=1M count=3 && sha256sum </tmp/data";
  const { stdout: expected } = await guest.run(["sh", "-c", random]);
  for (const [disk, bytes] of [
    ["/dev/vdb", local],
    ["/dev/vdc", remote],
  ] as const) {
    const script = `dd if=/tmp/data of=${disk} bs=1M seek=1 conv=fsync &&
      echo 3 >/proc/sys/vm/drop_caches &&
      dd if=${disk} bs=1M skip=1 | sha256sum`;
    const { status, stdout } = await guest.run(["sh", "-c", script]);
    assert.equal(status.success, true);
    assert.deepEqual(stdout, expected, disk);
    assert.deepEqual(bytes.subarray(MIB), await guest.fs.readFile("/tmp/data"), disk);
    assert.ok(bytes.subarray(0, MIB).every((byte) => byte === 0));
  }
});

guest_test("a disk with a serial has a name that doesn't change", async (_t, fixture) => {
  const longest = "0123456789#+.:=@_-aZ";
  const disk = (first: number, serial?: string) =>
    blockDevice(memory_storage(new Uint8Array(512).fill(first)), { serial });
  const guest = await fixture.spawn([disk(1, "data"), disk(2), disk(3, longest)]);

  for (const [name, serial, first] of [
    ["vdb", "data", 1],
    ["vdd", longest, 3],
  ] as const) {
    const link = `/dev/disk/by-id/virtio-${serial}`;
    assert.equal(await guest.fs.readTextFile(`/sys/block/${name}/serial`), serial);
    assert.equal(await guest.fs.realPath(link), `/dev/${name}`);
    assert.equal((await guest.fs.readFile(link))[0], first);
  }
  assert.equal(await guest.fs.readTextFile("/sys/block/vdc/serial"), "");
  const { stdout } = await guest.run(["ls", "/dev/disk/by-id"]);
  assert.equal(new TextDecoder().decode(stdout).split("\n").length - 1, 2);

  const agent = guestAgent();
  const devices = [agent, disk(1, "data"), disk(2, "data")];
  await using machine = await bootMachine({ cpus: 1, devices });
  await assert.rejects(agent.init(machine), /disks vd[ab] and vd[ab] have the same serial, data/);
});

test("a disk's serial can name a file", () => {
  const storage = memory_storage(new Uint8Array(512));
  for (const serial of ["a/b", "a b", "\u00e9", "x".repeat(21)]) {
    assert.throws(() => blockDevice(storage, { serial }), /at most 20 characters/);
  }
});

guest_test("a storage failure fails only its own request", async (_t, fixture) => {
  const bytes = new Uint8Array(4 * MIB).fill(0x61);
  const started = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<void>();
  const guest = await fixture.spawn([
    blockDevice({
      capacity: bytes.byteLength,
      async read(offset, target) {
        if (offset >= 3 * MIB) throw new Error("bad block");
        if (offset >= 2 * MIB) return target.byteLength - 1;
        if (offset >= MIB) {
          started.resolve();
          await slow.promise;
        }
        target.set(bytes.subarray(offset, offset + target.byteLength));
        return target.byteLength;
      },
      write() {
        throw new Error("disk full");
      },
      flush() {},
    }),
  ]);
  const read = (block: number, count = 1) =>
    dd(guest, "if=/dev/vdb", "of=/dev/null", "bs=64k", `skip=${block}`, `count=${count}`);

  // Requests are independent: another finishes while this one waits. It starts
  // at 0, because seeking would wait for the first read inside Linux.
  const waiting = read(16);
  await started.promise;
  assert.equal((await read(0, 4)).success, true);
  slow.resolve();
  assert.equal((await waiting).success, true);

  for (const block of [32, 48]) {
    const { success, stderr } = await read(block);
    assert.equal(success, false);
    assert.match(stderr, /I\/O error/);
  }
  const write = await dd(guest, "if=/dev/zero", "of=/dev/vdb", "bs=4096", "count=1", "conv=fsync");
  assert.equal(write.success, false);
  assert.match(write.stderr, /I\/O error/);
  assert.equal((await read(8)).success, true);
});

guest_test("a disk can be used again once it has closed after a kill", async (_t, fixture) => {
  const bytes = new Uint8Array(MIB);
  const started = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<void>();
  const device = blockDevice({
    ...memory_storage(bytes),
    async write(offset, data) {
      started.resolve();
      await slow.promise;
      bytes.set(data, offset);
      return data.byteLength;
    },
  });
  const guest = await fixture.spawn([device]);
  await guest.exec(["sh", "-c", "yes | dd of=/dev/vdb bs=4096 count=1 iflag=fullblock conv=fsync"]);
  await started.promise;

  let closed = false;
  void device.virtio.closed.then(() => (closed = true));
  await guest.machine.close();
  // The machine is gone, but its last write is not.
  assert.equal(closed, false);
  slow.resolve();
  await device.virtio.closed;

  const again = await fixture.spawn([blockDevice(memory_storage(bytes))]);
  const { stdout } = await again.run(["head", "-c", "4096", "/dev/vdb"]);
  assert.equal(new TextDecoder().decode(stdout), "y\n".repeat(2048));
});

// The tests below need requests that Linux never sends, or a moment that a
// guest cannot choose, so they write the ring by hand.

// Lays out block requests on a packed ring: each request is a readable
// header, its data descriptors, and a writable status byte.
function block_ring(memory: WebAssembly.Memory) {
  const available = 1 << 7;
  const next = 1;
  const writable = 1 << 1;
  let index = 0;
  let id = 0;
  let heap = 0x1000;
  const descriptor = (address: number, length: number, flags: number, chain_id: number) => {
    const view = new DataView(memory.buffer, index++ * 16, 16);
    view.setBigUint64(0, BigInt(address), true);
    view.setUint32(8, length, true);
    view.setUint16(12, chain_id, true);
    view.setUint16(14, available | flags, true);
  };
  return {
    request(type: number, sector: number, data: readonly { address?: number; length: number }[]) {
      const chain_id = id++;
      const header = heap;
      heap += 16;
      const view = new DataView(memory.buffer, header, 16);
      view.setUint32(0, type, true);
      view.setBigUint64(8, BigInt(sector), true);
      descriptor(header, 16, next, chain_id);
      const addresses = data.map(({ address, length }) => {
        const at = address ?? heap;
        if (address === undefined) heap += length;
        descriptor(at, length, next | (type === 0 ? writable : 0), chain_id);
        return at;
      });
      const status = heap++;
      new Uint8Array(memory.buffer, status, 1)[0] = 0xff;
      descriptor(status, 1, writable, chain_id);
      return { status: () => new Uint8Array(memory.buffer, status, 1)[0], addresses };
    },
  };
}

function block_machine(storage: Parameters<typeof blockDevice>[0]) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const device = blockDevice(storage);
  const imports = attach_devices({
    memory,
    devices: [device],
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
  });
  return { memory, device, imports, ring: block_ring(memory) };
}

const turns = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

test("virtio block fails requests outside its sectors or segment limit", async () => {
  const calls: number[] = [];
  const { device, imports, ring } = block_machine({
    capacity: 4096 + 100,
    read(offset, target) {
      calls.push(offset);
      return target.byteLength;
    },
  });
  // The trailing partial sector is not advertised, so it is out of range too.
  const straddling = ring.request(0, 7, [{ length: 1024 }]);
  const beyond = ring.request(0, 2 ** 60, [{ length: 512 }]);
  // SEG_MAX is 128; separate addresses keep the segments from merging.
  const segments = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ address: 0x8000 + i * 2, length: 1 }));
  // The ring is laid out below 0x1000, so 255 descriptors at most.
  const too_many = ring.request(0, 0, segments(129));
  const most = ring.request(0, 0, segments(114));
  const last = ring.request(0, 7, [{ length: 512 }]);
  imports.enable_vring(0, 0, 256, 0, 1);
  imports.notify(0, 0);
  await turns();

  assert.equal(straddling.status(), 1);
  assert.equal(beyond.status(), 1);
  assert.equal(too_many.status(), 1);
  assert.equal(most.status(), 0);
  assert.equal(last.status(), 0);
  assert.ok(
    calls.every((offset) => offset < 4096),
    "storage only sees advertised sectors",
  );
  await device.virtio.close();
});

test("virtio block flushes only after earlier writes complete", async () => {
  const write = Promise.withResolvers<void>();
  const events: string[] = [];
  const { device, imports, ring } = block_machine({
    capacity: 4096,
    read: (_offset, target) => target.byteLength,
    async write(_offset, data) {
      events.push("write started");
      await write.promise;
      events.push("write done");
      return data.byteLength;
    },
    flush() {
      events.push("flush");
    },
  });
  ring.request(1, 0, [{ length: 512 }]);
  const flush = ring.request(4, 0, []);
  imports.enable_vring(0, 0, 16, 0, 1);
  imports.notify(0, 0);

  await turns();
  assert.deepEqual(events, ["write started"]);
  assert.equal(flush.status(), 0xff);
  write.resolve();
  await turns();
  assert.deepEqual(events, ["write started", "write done", "flush"]);
  assert.equal(flush.status(), 0);
  await device.virtio.close();
});

test(
  "a block request failure that closes the device lets the close finish",
  { timeout: 5_000 },
  async () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const device = blockDevice({ capacity: 4096, read: (_offset, target) => target.byteLength });
    // Like a machine, report the failure by shutting down and returning that.
    let closing: Promise<void> | undefined;
    const imports = attach_devices({
      memory,
      devices: [device],
      trigger_irq() {},
      on_error() {
        return (closing ??= device.virtio.close());
      },
    });
    block_ring(memory).request(0, 0, [{ length: 512 }]);
    // A malformed request, unlike a storage failure, is the machine's failure:
    // shorten the header descriptor.
    new DataView(memory.buffer).setUint32(8, 8, true);
    imports.enable_vring(0, 0, 16, 0, 1);
    imports.notify(0, 0);
    for (let i = 0; i < 100 && !closing; i++) await turns(1);
    assert(closing, "the failure was reported");
    // The failure went to on_error; the close itself just has to finish.
    await closing;
  },
);

// A reset of a device that works on guest memory in place must not let the
// guest reuse that memory until in-flight storage calls have finished with it,
// even if the machine starts closing while the guest waits.
async function reset_during_slow_read(
  attach: (storage: Parameters<typeof blockDevice>[0]) => Promise<{
    memory: WebAssembly.Memory;
    imports: ReturnType<typeof attach_devices>;
    close(): Promise<void>;
  }>,
  { close_while_waiting = false } = {},
) {
  const slow = Promise.withResolvers<void>();
  let finished_with_memory = false;
  const { memory, imports, close } = await attach({
    capacity: 4096,
    async read(_offset, target) {
      await slow.promise;
      target.fill(0xaa);
      finished_with_memory = true;
      return target.byteLength;
    },
  });
  // A failed assertion must not leave the read, and so the close, hanging.
  try {
    const ring = block_ring(memory);
    const read = ring.request(0, 0, [{ length: 512 }]);
    imports.enable_vring(0, 0, 16, 0, 1);
    imports.notify(0, 0);
    await turns();

    const done = 0x8000;
    const done_word = () => new Int32Array(memory.buffer, done, 1)[0];
    imports.reset(0, done);
    imports.disable_vring(0, 0);
    const closing = close_while_waiting ? close() : undefined;
    await turns();
    assert.equal(done_word(), 0, "reset waits for the read that holds guest memory");

    slow.resolve();
    for (let i = 0; i < 100 && done_word() === 0; i++) await turns(1);
    assert.equal(done_word(), 1);
    assert.equal(finished_with_memory, true, "storage finished before the reset was acknowledged");

    // The guest now reuses the buffer and the status byte. Nothing may write
    // to them afterwards, and the stale completion is never published.
    const target = new Uint8Array(memory.buffer, read.addresses[0]!, 512);
    target.fill(0x55);
    const status = new Uint8Array(memory.buffer, read.addresses[0]! + 512, 1);
    status[0] = 0x55;
    await turns();
    assert.ok(target.every((byte) => byte === 0x55));
    assert.equal(status[0], 0x55);
    assert.equal(new DataView(memory.buffer, 0, 16).getUint16(14, true) & (1 << 15), 0);
    await (closing ?? close());
  } finally {
    slow.resolve();
  }
}

async function local_block(storage: Parameters<typeof blockDevice>[0]) {
  const { memory, device, imports } = block_machine(storage);
  return { memory, imports, close: () => device.virtio.close() };
}

async function remote_block(storage: Parameters<typeof blockDevice>[0]) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const channel = new MessageChannel();
  serveDevice(channel.port1, blockDevice(storage));
  const device = await workerDevice(channel.port2);
  const imports = attach_devices({
    memory,
    devices: [device],
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
  });
  return {
    memory,
    imports,
    async close() {
      await device.virtio.close();
      channel.port1.close();
      channel.port2.close();
    },
  };
}

test("a block reset waits for in-flight storage to finish with guest memory", async () => {
  await reset_during_slow_read(local_block);
});

test("a block reset still waits for storage when the device closes meanwhile", async () => {
  await reset_during_slow_read(local_block, { close_while_waiting: true });
});

test(
  "a remote block reset waits for the worker to finish with guest memory",
  { timeout: 5_000 },
  async () => {
    await reset_during_slow_read(remote_block);
  },
);

test(
  "a remote block reset still waits for the worker when the device closes meanwhile",
  { timeout: 5_000 },
  async () => {
    await reset_during_slow_read(remote_block, { close_while_waiting: true });
  },
);
