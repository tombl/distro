// SPDX-License-Identifier: MIT

import { nonzero_runs } from "./nonzero-pages.ts";

/**
 * Zeroes every 4 KiB page of a shared memory that holds a non-zero byte, so
 * that the memory reads as zero like a new one. Pages that were never
 * written stay untouched: reading them maps no memory.
 */
export function zero_memory(memory: WebAssembly.Memory): void {
  memory.grow(0);
  const bytes = new Uint8Array(memory.buffer);
  for (const [start, run] of nonzero_runs(memory, bytes.length)) bytes.fill(0, start, start + run);
}
