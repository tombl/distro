// SPDX-License-Identifier: MIT

/**
 * The buffer of a memory that other threads grow, for a view that ends at
 * `end`. After such growth, V8 can still give this thread the shorter buffer
 * for a moment, though the guest already uses the new part. Growing by nothing
 * gets the current one.
 */
export function memory_buffer(memory: WebAssembly.Memory, end: number): ArrayBuffer {
  if (end > memory.buffer.byteLength) memory.grow(0);
  return memory.buffer;
}
