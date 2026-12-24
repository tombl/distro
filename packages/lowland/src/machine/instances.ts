// SPDX-License-Identifier: MIT

/*
 * Growing a shared memory makes WebKit update every instance that imports
 * it, in every worker, through the instance's WebAssembly.Memory object. An
 * instance destroyed after that object, by the same garbage collection or as
 * its worker ends, is still found in between, and the web process crashes on
 * a null pointer: https://bugs.webkit.org/show_bug.cgi?id=328088, fixed in
 * Safari 27.3. So in an older WebKit a worker destroys the instance first: it
 * holds the memory until a collection has destroyed the instance, and ends
 * only once it has no instance left.
 */

import { platform } from "./platform.ts";

let live = 0;
let on_none: (() => void) | null = null;

// The registry holds each memory until it has reported the instance.
const registry = new FinalizationRegistry<WebAssembly.Memory[]>(() => {
  if (--live === 0) on_none?.();
});

/** Keeps the memories an instance imports until the instance is destroyed. */
export function outlive_instance(
  instance: WebAssembly.Instance,
  ...memories: WebAssembly.Memory[]
): void {
  if (!platform.memories_must_outlive_instances) return;
  live++;
  registry.register(instance, memories);
}

/**
 * Has the engine collect, which an idle worker does not do by itself. WebKit
 * collects once a worker has allocated about as much as its heap held after
 * the last collection, counting the whole size of each shared memory. V8
 * collects when one buffer is this large. Neither touches the buffers' pages.
 * transfer() frees a buffer at once, so that it only counts as allocated;
 * Firefox does not count it then, so there the buffers wait for the
 * collection, which two of them start.
 *
 * WebKit takes buffers from the address space that shared memories reserve.
 * If that runs out, large ones fail, and it fills up for good unless smaller
 * ones let the workers that ended give theirs back.
 */
export function allocate(): void {
  let left = 256 * 2 ** 20;
  let size = left;
  while (left > 0 && size >= 2 ** 16) {
    try {
      const buffer = new ArrayBuffer(size);
      if (platform.counts_freed_buffers) buffer.transfer(0);
      left -= size;
    } catch {
      size /= 4;
    }
  }
}

/**
 * Calls back once every instance is destroyed, some 40 ms after the last
 * reference to one is gone. The caller must have dropped them all.
 */
export function after_instances(callback: () => void): void {
  if (live === 0) return callback();
  let timeout: ReturnType<typeof setTimeout>;
  let calls = 0;
  const collect = () => {
    allocate();
    // Back off after the 200 ms or so that a busy page takes.
    timeout = setTimeout(collect, ++calls < 50 ? 4 : 1000);
  };
  on_none = () => {
    clearTimeout(timeout);
    on_none = null;
    callback();
  };
  collect();
}
