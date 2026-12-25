// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate, setTimeout } from "node:timers/promises";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { attach_devices } from "../../test/virtio.ts";
import { type DisplaySink, gpuDevice, type GpuRenderer } from "./gpu.ts";

/** A renderer that only runs command buffers. */
const renderer_for = (submit: GpuRenderer["submit"]): GpuRenderer => ({
  capset: 63,
  createContext() {},
  destroyContext() {},
  createResource() {},
  destroyResource() {},
  attachResource() {},
  detachResource() {},
  submit,
  present() {},
  reset() {},
});

/** Keeps a copy of what the display shows, or `undefined` while it is off. */
class Screen implements DisplaySink {
  size: [number, number] | undefined;
  #pixels = new Uint8ClampedArray();

  present(image: Parameters<DisplaySink["present"]>[0]) {
    this.size = [image.width, image.height];
    this.#pixels = image.data.slice();
  }

  blank() {
    this.size = undefined;
  }

  pixel(x: number, y: number) {
    const at = (y * this.size![0] + x) * 4;
    return [...this.#pixels.subarray(at, at + 4)];
  }
}

async function sh(guest: TestGuest, script: string) {
  const { status, stdout, stderr } = await guest.run(["sh", "-ec", script]);
  assert.equal(status.success, true, new TextDecoder().decode(stderr));
  return new TextDecoder().decode(stdout);
}

async function until(condition: () => boolean | Promise<boolean>, what: string) {
  for (const deadline = performance.now() + 10_000; !(await condition()); await setTimeout(20)) {
    assert.ok(performance.now() < deadline, `timed out: ${what}`);
  }
}

// Linux copies the framebuffer to the device when it has 3D, and shares its
// pages when it does not.
for (const [name, renderer] of [
  ["a display shows the guest's framebuffer and turns off", undefined],
  ["a display with a renderer shows the same framebuffer", renderer_for(() => {})],
] as const) {
  guest_test(name, async (_t, fixture) => {
    const screen = new Screen();
    const guest = await fixture.spawn([
      gpuDevice({ width: 640, height: 480, sink: screen, renderer }),
    ]);
    const blank = "/sys/class/graphics/fb0/blank";
    // The bytes are blue, green, red and unused. 1283 is x = 3, y = 2.
    const draw = (seek: number) =>
      `printf '\\020\\200\\377\\000' | dd of=/dev/fb0 bs=4 seek=${seek} conv=notrunc`;

    await sh(guest, `${draw(1283)}; echo 0 >${blank}`);
    await until(() => screen.size !== undefined, "the display turns on");
    assert.deepEqual(screen.size, [640, 480]);
    await until(() => screen.pixel(3, 2)[0] !== 0, "the first pixel");
    assert.deepEqual(screen.pixel(3, 2), [255, 128, 16, 255]);
    assert.deepEqual(screen.pixel(2, 3), [0, 0, 0, 255]);

    // Only the last pixel's row is sent now, and the rest of the picture stays.
    await sh(guest, draw(640 * 480 - 1));
    await until(() => screen.pixel(639, 479)[0] !== 0, "the last pixel");
    assert.deepEqual(screen.pixel(639, 479), [255, 128, 16, 255]);
    assert.deepEqual(screen.pixel(3, 2), [255, 128, 16, 255]);

    await sh(guest, `echo 4 >${blank}`);
    await until(() => screen.size === undefined, "the display turns off");
  });
}

guest_test("a guest sees the display's new size", async (_t, fixture) => {
  const gpu = gpuDevice({ width: 640, height: 480, sink: new Screen() });
  const guest = await fixture.spawn([gpu]);
  const preferred = async () => (await sh(guest, "head -n 1 /sys/class/drm/card0-*/modes")).trim();
  assert.equal(await preferred(), "640x480");
  gpu.resize(1000, 700);
  // The kernel asks again only when a program looks for displays.
  await until(async () => {
    await sh(guest, "echo detect >$(echo /sys/class/drm/card0-*/status)");
    return (await preferred()) === "1000x700";
  }, "the new size");
});

// Guest programs need a GL library for 3D, and Linux chooses what it copies, so
// the tests below play the driver themselves.

const OK = 0x1100;
const ERR_INVALID_CONTEXT_ID = 0x1204;
const ERR_INVALID_PARAMETER = 0x1205;

const CREATE_2D = 0x0101;
const SET_SCANOUT = 0x0103;
const FLUSH = 0x0104;
const TRANSFER_2D = 0x0105;
const ATTACH_BACKING = 0x0106;
const CREATE_BLOB = 0x010c;
const CREATE_CONTEXT = 0x0200;
const ATTACH_RESOURCE = 0x0202;
const DETACH_RESOURCE = 0x0203;
const SUBMIT = 0x0207;

const HEADER = 24;
const QUEUE_SIZE = 64;
const GUEST_BUFFER = 0x8000;

const words = (...values: number[]) => new Uint8Array(new Uint32Array(values).buffer);

/** A driver for one GPU's control queue, which must send under 32 commands. */
function drive(t: TestContext, submit?: GpuRenderer["submit"]) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const screen = new Screen();
  const renderer = submit && renderer_for(submit);
  const device = gpuDevice({ width: 64, height: 64, sink: screen, renderer });
  const imports = attach_devices({
    memory,
    devices: [device],
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
  });
  imports.enable_vring(0, 0, QUEUE_SIZE, 0, 1);

  let sent = 0;
  let next = 0x1000;
  const descriptor = (index: number, address: number, length: number, flags: number) => {
    const view = new DataView(memory.buffer, index * 16, 16);
    view.setBigUint64(0, BigInt(address), true);
    view.setUint32(8, length, true);
    view.setUint16(12, sent, true);
    view.setUint16(14, flags | (1 << 7), true);
  };
  return {
    memory,
    screen,
    /** Sends a command and returns a function that reads its response's type. */
    send(type: number, body: Uint8Array, { context = 0, fence = 0, ring = -1 } = {}) {
      const flags = (fence ? 1 : 0) | (ring >= 0 ? 2 : 0);
      const request = next;
      const response = request + HEADER + body.length;
      next = response + HEADER;
      const header = words(type, flags, fence, 0, context, Math.max(ring, 0));
      new Uint8Array(memory.buffer).set(header, request);
      new Uint8Array(memory.buffer).set(body, request + HEADER);
      descriptor(sent * 2, request, HEADER + body.length, 1);
      descriptor(sent * 2 + 1, response, HEADER, 2);
      sent += 1;
      imports.notify(0, 0);
      return () => new Uint32Array(memory.buffer.slice(response, response + 4))[0];
    },
  };
}

test("a context reaches only the guest memory attached to it", async (t) => {
  const { memory, send } = drive(t, (_context, commands, buffer) => {
    const [resource] = new Uint32Array(commands[0]!.slice().buffer);
    buffer(resource!).write(4, new Uint8Array([1, 2, 3]));
  });
  const submit = (context: number) => send(SUBMIT, words(4, 0, 7), { context });
  const written = () => [...new Uint8Array(memory.buffer, GUEST_BUFFER, 8).slice()];

  // Blob 7: one guest memory entry of 4096 bytes.
  send(CREATE_BLOB, words(7, 1, 0, 1, 0, 0, 4096, 0, GUEST_BUFFER, 0, 4096, 0));
  const early = send(ATTACH_RESOURCE, words(7, 0), { context: 2 });
  send(CREATE_CONTEXT, words(0, 63), { context: 1 });
  send(CREATE_CONTEXT, words(0, 63), { context: 2 });
  send(ATTACH_RESOURCE, words(7, 0), { context: 1 });
  const other = submit(2);
  const missing = submit(3);
  await setImmediate();
  assert.equal(early(), ERR_INVALID_CONTEXT_ID);
  assert.equal(other(), ERR_INVALID_PARAMETER);
  assert.equal(missing(), ERR_INVALID_CONTEXT_ID);
  assert.deepEqual(written(), [0, 0, 0, 0, 0, 0, 0, 0]);

  const own = submit(1);
  await setImmediate();
  assert.equal(own(), OK);
  assert.deepEqual(written(), [0, 0, 0, 0, 1, 2, 3, 0]);

  send(DETACH_RESOURCE, words(7, 0), { context: 1 });
  const detached = submit(1);
  await setImmediate();
  assert.equal(detached(), ERR_INVALID_PARAMETER);
});

test("fences signal in order on a ring, and rings do not wait for each other", async (t) => {
  const slow = Promise.withResolvers<void>();
  // Before the device closes, which waits for its work.
  t.after(() => slow.resolve());
  const { send } = drive(t, (_context, commands) => {
    if (commands[0]![0] === 1) return slow.promise;
  });
  const submit = (context: number, ring: number, fence: number, command: number) =>
    send(SUBMIT, words(4, 0, command), { context, ring, fence });
  send(CREATE_CONTEXT, words(0, 63), { context: 1 });
  send(CREATE_CONTEXT, words(0, 63), { context: 2 });

  const first = submit(1, 0, 1, 1);
  const second = submit(1, 0, 2, 0);
  const other_ring = submit(1, 1, 3, 0);
  const other_context = submit(2, 0, 4, 0);
  await setImmediate();
  assert.deepEqual([first(), second()], [0, 0]);
  assert.deepEqual([other_ring(), other_context()], [OK, OK]);

  slow.resolve();
  await setImmediate();
  assert.deepEqual([first(), second()], [OK, OK]);
  const later = submit(1, 0, 5, 0);
  await setImmediate();
  assert.equal(later(), OK);
});

test("a device without a renderer refuses 3D contexts", async (t) => {
  const { send } = drive(t);
  const create = send(CREATE_CONTEXT, words(0, 63), { context: 1 });
  const submit = send(SUBMIT, words(4, 0, 0), { context: 1 });
  await setImmediate();
  assert.deepEqual([create(), submit()], [ERR_INVALID_CONTEXT_ID, ERR_INVALID_CONTEXT_ID]);
});

test("a transfer copies only its rectangle", async (t) => {
  const { memory, screen, send } = drive(t);
  // An 8 by 8 picture whose pixels are 0x00YYXX in red, green and blue. Its
  // memory is in two pieces that meet inside the rectangle's second row.
  const split = 4 * 32 + 3 * 4;
  const second = GUEST_BUFFER + 0x1000;
  for (let i = 0; i < 64; i++) {
    const at = i * 4 < split ? GUEST_BUFFER + i * 4 : second + i * 4 - split;
    new Uint8Array(memory.buffer).set([i % 8, i >> 3, 0, 0], at);
  }
  send(CREATE_2D, words(1, 2, 8, 8));
  send(ATTACH_BACKING, words(1, 2, GUEST_BUFFER, 0, split, 0, second, 0, 256 - split, 0));
  send(SET_SCANOUT, words(0, 0, 8, 8, 0, 1));
  // 3 by 2 pixels at x = 2, y = 3, where the offset is that of the first one.
  const transfer = send(TRANSFER_2D, words(2, 3, 3, 2, 3 * 32 + 2 * 4, 0, 1, 0));
  send(FLUSH, words(0, 0, 8, 8, 1, 0));
  await setImmediate();
  assert.equal(transfer(), OK);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const inside = x >= 2 && x < 5 && y >= 3 && y < 5;
      assert.deepEqual(screen.pixel(x, y), inside ? [0, y, x, 255] : [0, 0, 0, 0], `${x}, ${y}`);
    }
  }
});
