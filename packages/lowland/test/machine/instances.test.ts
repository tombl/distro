// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { allocate } from "../../src/machine/instances.ts";

/** The buffers that allocate() makes when only `room` bytes are free. */
function allocated(t: { mock: typeof test.mock }, room: number): number[] {
  const sizes: number[] = [];
  const mocked = t.mock.method(globalThis, "ArrayBuffer", function (size: number) {
    if (size > room) throw new RangeError("Out of memory");
    sizes.push(size);
    return { transfer() {} };
  });
  allocate();
  mocked.mock.restore();
  return sizes;
}

test("asks for a collection with a large buffer, or smaller ones if little room is left", (t) => {
  const MiB = 2 ** 20;
  assert.deepEqual(allocated(t, Infinity), [256 * MiB]);
  for (const room of [255 * MiB, 63 * MiB, 5 * MiB, 2 ** 16]) {
    const sizes = allocated(t, room);
    assert.ok(sizes.every((size) => size <= room));
    assert.equal(
      sizes.reduce((sum, size) => sum + size, 0),
      256 * MiB,
    );
  }
});

test("gives up for now without any room", (t) => {
  assert.deepEqual(allocated(t, 0), []);
});
