// SPDX-License-Identifier: MIT

/*
 * WebKit before Safari 27.3 can crash the page when a shared memory grows:
 * https://bugs.webkit.org/show_bug.cgi?id=328088. Growing updates every
 * instance that imports the memory, in every worker, through the instance's
 * WebAssembly.Memory. If a worker is ending, or one garbage collection takes
 * both, that object can be gone while the instance is still found.
 *
 * So in those versions a worker keeps the memory until the instance has been
 * collected, and ends only when it has no instance left. Delete this file and
 * platform.growth_can_crash once the library requires Safari 27.3.
 */

import { platform } from "../platform.ts";

let instances = 0;
let on_collected = () => {};

// Holds each memory until the instance that imports it has been collected.
const memories = new FinalizationRegistry<WebAssembly.Memory>(() => {
  if (--instances === 0) on_collected();
});

/** Keeps a memory for as long as an instance that imports it. */
export function keep_memory(memory: WebAssembly.Memory, instance: WebAssembly.Instance): void {
  if (!platform.growth_can_crash) return;
  instances++;
  memories.register(instance, memory);
}

/**
 * Calls `exit`, which must end this worker, once every instance has been
 * collected. Nothing may refer to one after the caller has returned.
 */
export function exit_after_instances(exit: () => void): void {
  if (instances === 0) return exit();
  on_collected = exit;

  // An idle worker only collects once it has allocated enough. transfer()
  // frees a buffer at once, before any of its pages are used. Buffers share
  // one address space with memories, so large ones would take the room that
  // new programs need.
  let size = 4 * 2 ** 20;
  let delay = 4;
  const collect = () => {
    setTimeout(collect, (delay *= 1.1));
    try {
      for (let n = 0; n < 256 * 2 ** 20; n += size) new ArrayBuffer(size).transfer(0);
    } catch {
      // Memories have filled the address space. Only a smaller buffer fits.
      size = Math.max(size / 4, 2 ** 16);
    }
  };
  collect();
}
