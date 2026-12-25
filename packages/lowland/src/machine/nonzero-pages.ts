// SPDX-License-Identifier: MIT

import pages from "./pages.wat.ts";
import { keep_memory } from "./webkit-memories.ts";

const PAGE = 4096;

/**
 * Copies all of source to the start of destination, which must be new. Most of
 * a program's memory was never written. Copying only the 4 KiB pages that hold
 * something is faster, and the new memory never takes room for the others.
 */
export function copy_nonzero_pages(source: WebAssembly.Memory, destination: WebAssembly.Memory) {
  // Each fork has a new worker, where JavaScript would scan before the engine
  // has optimized it. That takes several times as long.
  const instance = new WebAssembly.Instance(new WebAssembly.Module(pages), {
    user: { memory: source },
  });
  keep_memory(source, instance);
  const find = instance.exports["find"] as (page: number, end: number, zero: 0 | 1) => number;

  const from = new Uint8Array(source.buffer);
  const to = new Uint8Array(destination.buffer);
  const count = from.byteLength / PAGE;
  for (let end = 0, start; (start = find(end, count, 0)) < count;) {
    end = find(start, count, 1);
    to.set(from.subarray(start * PAGE, end * PAGE), start * PAGE);
  }
}
