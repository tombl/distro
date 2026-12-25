// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { type DisplaySink, gpuDevice } from "./gpu.ts";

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

guest_test("a display shows the guest's framebuffer and turns off", async (_t, fixture) => {
  const screen = new Screen();
  const guest = await fixture.spawn([gpuDevice({ width: 640, height: 480, sink: screen })]);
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
