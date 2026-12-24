// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { collection_polls } from "../../src/machine/collection.ts";

/** Sleeps until `woken`, and returns when the thread woke by itself. */
function sleep(next_wait: (waits: number) => number, clock: { now: number }, woken: number) {
  const wakes = [];
  for (let waits = 0; clock.now < woken; waits++) {
    clock.now = Math.min(woken, clock.now + next_wait(waits));
    if (clock.now < woken) wakes.push(clock.now);
  }
  return wakes;
}

test("a sleeping thread polls soon, then less often, but never stops", () => {
  const clock = { now: 0 };
  const next_wait = collection_polls(() => clock.now);
  const wakes = [20, 40, 60, 100, 180, 340, 660, 1300, 2580, 5140, 10140, 15140];
  assert.deepEqual(sleep(next_wait, clock, 20_000), wakes);
  // Work can start another collection.
  assert.deepEqual(sleep(next_wait, clock, 20_070), [20_020, 20_040, 20_060]);
});

test("a thread that is always woken early still polls", (t) => {
  const clock = { now: 0 };
  const next_wait = collection_polls(() => clock.now);
  const allocations = t.mock.method(globalThis, "ArrayBuffer", ArrayBuffer);
  while (clock.now < 1000) assert.deepEqual(sleep(next_wait, clock, clock.now + 5), []);
  assert.equal(allocations.mock.callCount(), 50);
});
