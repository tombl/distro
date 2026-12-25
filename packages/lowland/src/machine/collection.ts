// SPDX-License-Identifier: MIT

/*
 * WebKit's workers share the threads that mark garbage. A worker that sleeps
 * in the middle of its own collection keeps those threads, and any collection
 * that waits for them never ends: a program hangs as it starts, or the whole
 * page freezes. A worker that runs Wasm only lets its collection go on when it
 * allocates in JavaScript.
 *
 * So there the device tree has /chosen/limit-sleep. The kernel then reads the
 * clock before a thread sleeps, and wakes it to do so again, soon at first and
 * then ever less often. Each reading allocates here.
 *
 * This covers threads that wait for work. Waits that another worker ends
 * within moments, for a lock or an exec, still have no limit.
 */

// The buffer is the allocation. It holds the time of the last one, because a
// minifier would remove an unused buffer.
const allocate = (time: number) => new Float64Array(new ArrayBuffer(512)).fill(time);
let last = allocate(-Infinity);

/** Allocates, at most every 20 ms because the kernel reads the clock often. */
export function let_collection_finish(now: number): void {
  if (now - last[0]! >= 20) last = allocate(now);
}
