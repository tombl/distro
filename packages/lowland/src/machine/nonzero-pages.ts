// SPDX-License-Identifier: MIT

const PAGE = 4096;
const PAGE_WORDS = PAGE / 4;

/**
 * Calls run(start, length) for each run of 4 KiB pages in the first length
 * bytes of memory that hold a non-zero byte, in order. length must be a
 * whole number of pages. Pages that were never written stay untouched:
 * reading them maps no memory.
 */
export function for_nonzero_pages(
  memory: WebAssembly.Memory,
  length: number,
  run: (start: number, length: number) => void,
): void {
  if (length % PAGE !== 0 || length > memory.buffer.byteLength) {
    throw new RangeError("length must be a whole number of pages within the memory");
  }
  const words = new Int32Array(memory.buffer, 0, length / 4);
  let start = -1;
  for (let page = 0; page < words.length; page += PAGE_WORDS) {
    let nonzero = 0;
    for (let i = page, end = page + PAGE_WORDS; i < end && nonzero === 0; i += 8) {
      nonzero =
        words[i]! |
        words[i + 1]! |
        words[i + 2]! |
        words[i + 3]! |
        words[i + 4]! |
        words[i + 5]! |
        words[i + 6]! |
        words[i + 7]!;
    }
    if (nonzero !== 0) {
      if (start < 0) start = page * 4;
    } else if (start >= 0) {
      run(start, page * 4 - start);
      start = -1;
    }
  }
  if (start >= 0) run(start, length - start);
}

/**
 * Copies the first length bytes of source into destination, which must read
 * as zero there, as a fresh memory does. Only the source's non-zero pages
 * are copied, so the destination's other pages never become resident.
 */
export function copy_nonzero_pages(
  source: WebAssembly.Memory,
  destination: Uint8Array,
  length: number,
): void {
  const from = new Uint8Array(source.buffer, 0, length);
  for_nonzero_pages(source, length, (start, run) =>
    destination.set(from.subarray(start, start + run), start),
  );
}
