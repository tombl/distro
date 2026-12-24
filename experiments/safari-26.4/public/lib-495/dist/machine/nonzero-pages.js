// SPDX-License-Identifier: MIT
const PAGE = 4096;
const PAGE_WORDS = PAGE / 4;
/**
 * Returns the [start, length] of each run of 4 KiB pages in the first length
 * bytes of memory that hold a non-zero byte, in order. length must be a
 * whole number of pages. Pages that were never written stay untouched:
 * reading them maps no memory.
 *
 * This doesn't take a callback, because V8 can abort the process while it
 * optimizes a loop that calls one ("UpdateType error ... CheckClosure"): it
 * types the call by feedback that a garbage collection can drop meanwhile.
 */
export function nonzero_runs(memory, length) {
    if (length % PAGE !== 0 || length > memory.buffer.byteLength) {
        throw new RangeError("length must be a whole number of pages within the memory");
    }
    const words = new Int32Array(memory.buffer, 0, length / 4);
    const runs = [];
    let start = -1;
    for (let page = 0; page < words.length; page += PAGE_WORDS) {
        let nonzero = 0;
        for (let i = page, end = page + PAGE_WORDS; i < end && nonzero === 0; i += 8) {
            nonzero =
                words[i] |
                    words[i + 1] |
                    words[i + 2] |
                    words[i + 3] |
                    words[i + 4] |
                    words[i + 5] |
                    words[i + 6] |
                    words[i + 7];
        }
        if (nonzero !== 0) {
            if (start < 0)
                start = page * 4;
        }
        else if (start >= 0) {
            runs.push([start, page * 4 - start]);
            start = -1;
        }
    }
    if (start >= 0)
        runs.push([start, length - start]);
    return runs;
}
/**
 * Copies the first length bytes of source into destination, which must read
 * as zero there, as a fresh memory does. Only the source's non-zero pages
 * are copied, so the destination's other pages never become resident.
 */
export function copy_nonzero_pages(source, destination, length) {
    const from = new Uint8Array(source.buffer, 0, length);
    for (const [start, run] of nonzero_runs(source, length)) {
        destination.set(from.subarray(start, start + run), start);
    }
}
