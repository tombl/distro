// SPDX-License-Identifier: MIT

import { outlive_instance } from "./instances.ts";

const PAGE = 4096;
const PAGE_WORDS = PAGE / 4;

/*
 * (module
 *   (import "user" "memory" (memory 0 65536 shared))
 *   ;; The first 4 KiB page from $page, and below $end, that holds a non-zero
 *   ;; byte, or with $zero set, that holds none. $end if there is none.
 *   (func (export "find") (param $page i32) (param $end i32) (param $zero i32) (result i32)
 *     (local $p i32) (local $stop i32) (local $any v128)
 *     (block $done
 *       (loop $next
 *         (br_if $done (i32.ge_u (local.get $page) (local.get $end)))
 *         (local.set $p (i32.shl (local.get $page) (i32.const 12)))
 *         (local.set $stop (i32.add (local.get $p) (i32.const 4032)))
 *         (loop $scan
 *           (local.set $any
 *             (v128.or
 *               (v128.or (v128.load (local.get $p)) (v128.load offset=16 (local.get $p)))
 *               (v128.or (v128.load offset=32 (local.get $p)) (v128.load offset=48 (local.get $p)))))
 *           (if (i32.eqz (v128.any_true (local.get $any)))
 *             (then
 *               (if (i32.ne (local.get $p) (local.get $stop))
 *                 (then
 *                   (local.set $p (i32.add (local.get $p) (i32.const 64)))
 *                   (br $scan))))))
 *         (br_if $done (i32.ne (v128.any_true (local.get $any)) (local.get $zero)))
 *         (local.set $page (i32.add (local.get $page) (i32.const 1)))
 *         (br $next)))
 *     (local.get $page)))
 */
const FIND = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x01, 0x60, 0x03, 0x7f, 0x7f, 0x7f,
  0x01, 0x7f, 0x02, 0x13, 0x01, 0x04, 0x75, 0x73, 0x65, 0x72, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72,
  0x79, 0x02, 0x03, 0x00, 0x80, 0x80, 0x04, 0x03, 0x02, 0x01, 0x00, 0x07, 0x08, 0x01, 0x04, 0x66,
  0x69, 0x6e, 0x64, 0x00, 0x00, 0x0a, 0x75, 0x01, 0x73, 0x02, 0x02, 0x7f, 0x01, 0x7b, 0x02, 0x40,
  0x03, 0x40, 0x20, 0x00, 0x20, 0x01, 0x4f, 0x0d, 0x01, 0x20, 0x00, 0x41, 0x0c, 0x74, 0x21, 0x03,
  0x20, 0x03, 0x41, 0xc0, 0x1f, 0x6a, 0x21, 0x04, 0x03, 0x40, 0x20, 0x03, 0xfd, 0x00, 0x04, 0x00,
  0x20, 0x03, 0xfd, 0x00, 0x04, 0x10, 0xfd, 0x50, 0x20, 0x03, 0xfd, 0x00, 0x04, 0x20, 0x20, 0x03,
  0xfd, 0x00, 0x04, 0x30, 0xfd, 0x50, 0xfd, 0x50, 0x21, 0x05, 0x20, 0x05, 0xfd, 0x53, 0x45, 0x04,
  0x40, 0x20, 0x03, 0x20, 0x04, 0x47, 0x04, 0x40, 0x20, 0x03, 0x41, 0xc0, 0x00, 0x6a, 0x21, 0x03,
  0x0c, 0x02, 0x0b, 0x0b, 0x0b, 0x20, 0x05, 0xfd, 0x53, 0x20, 0x02, 0x47, 0x0d, 0x01, 0x20, 0x00,
  0x41, 0x01, 0x6a, 0x21, 0x00, 0x0c, 0x00, 0x0b, 0x0b, 0x20, 0x00, 0x0b,
]);

type Find = (page: number, end: number, zero: 0 | 1) => number;

/** Null where the engine lacks Wasm SIMD. */
let find_module: WebAssembly.Module | null | undefined;
// Weak on both sides: outlive_instance() holds the memory for as long as the
// instance lives, which the memory must not hold in turn.
const finds = new WeakMap<WebAssembly.Memory, WeakRef<Find>>();

function find_in(memory: WebAssembly.Memory): Find | null {
  if (find_module === undefined) {
    find_module = WebAssembly.validate(FIND) ? new WebAssembly.Module(FIND) : null;
  }
  if (!find_module) return null;
  let find = finds.get(memory)?.deref();
  if (!find) {
    const instance = new WebAssembly.Instance(find_module, { user: { memory } });
    outlive_instance(instance, memory);
    find = instance.exports.find as Find;
    finds.set(memory, new WeakRef(find));
  }
  return find;
}

/**
 * Returns the [start, length] of each run of 4 KiB pages in the first length
 * bytes of memory that hold a non-zero byte, in order. length must be a
 * whole number of pages. Pages that were never written stay untouched:
 * reading them maps no memory.
 *
 * Every fork of a shell scans all of its memory, some tens of MB. In Wasm
 * 24 MB take about 0.5 ms. In JS they take 2.5 ms once the loop is optimized
 * and up to 15 ms before, and each worker optimizes its JS on its own.
 */
export function nonzero_runs(
  memory: WebAssembly.Memory,
  length: number,
): [start: number, length: number][] {
  if (length % PAGE !== 0 || length > memory.buffer.byteLength) {
    throw new RangeError("length must be a whole number of pages within the memory");
  }
  const find = find_in(memory);
  if (!find) return nonzero_runs_in_js(memory, length);
  const pages = length / PAGE;
  const runs: [number, number][] = [];
  for (let start = find(0, pages, 0); start < pages;) {
    const end = find(start, pages, 1);
    runs.push([start * PAGE, (end - start) * PAGE]);
    start = find(end, pages, 0);
  }
  return runs;
}

/**
 * nonzero_runs() without Wasm SIMD.
 *
 * This doesn't take a callback, because V8 can abort the process while it
 * optimizes a loop that calls one ("UpdateType error ... CheckClosure"): it
 * types the call by feedback that a garbage collection can drop meanwhile.
 */
export function nonzero_runs_in_js(
  memory: WebAssembly.Memory,
  length: number,
): [start: number, length: number][] {
  const words = new Int32Array(memory.buffer, 0, length / 4);
  const runs: [number, number][] = [];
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
      runs.push([start, page * 4 - start]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, length - start]);
  return runs;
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
  for (const [start, run] of nonzero_runs(source, length)) {
    destination.set(from.subarray(start, start + run), start);
  }
}
