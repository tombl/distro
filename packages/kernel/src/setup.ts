// SPDX-License-Identifier: MIT

/*
 * A worker sends a worker it spawns that worker's InitMessage over a
 * MessagePort that reaches the new worker through the page. If the sender
 * closes before the message is delivered, Firefox drops it, even though the
 * port carries its queued messages with it. That leaves the new worker, and
 * the task it was to run, waiting forever. So a worker counts the workers it
 * spawned that have yet to receive their InitMessage, each of them decrements
 * the count on receipt, and the worker waits for the count to reach zero
 * before it closes.
 *
 * The count lives in shared memory, so the spawning worker keeps no state per
 * spawn and needs no turn of its event loop, which a worker running kernel
 * code never takes, to see the count settle.
 */

/** The count of a worker's spawned workers that have yet to receive setup. */
export type SetupCounter = Int32Array<SharedArrayBuffer>;

export function create_setup_counter(): SetupCounter {
  return new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
}

/** Records a spawned worker's InitMessage as sent. */
export function setup_sent(counter: SetupCounter): void {
  Atomics.add(counter, 0, 1);
}

/** Records, from the spawned worker, that its InitMessage arrived. */
export function setup_received(counter: SetupCounter): void {
  Atomics.sub(counter, 0, 1);
  Atomics.notify(counter, 0);
}

// Wait in slices so that a host terminating the worker never waits on an
// engine that does not interrupt Atomics.wait.
const WAIT_SLICE_MS = 100;

/**
 * Blocks until every spawned worker received its InitMessage, or until
 * timeout_ms elapsed. Returns how many have yet to receive it.
 */
export function wait_for_setups(counter: SetupCounter, timeout_ms: number): number {
  const deadline = performance.now() + timeout_ms;
  let pending: number;
  while ((pending = Atomics.load(counter, 0)) !== 0) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    Atomics.wait(counter, 0, pending, Math.min(remaining, WAIT_SLICE_MS));
  }
  return pending;
}
