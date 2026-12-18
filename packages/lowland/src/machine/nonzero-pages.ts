// SPDX-License-Identifier: MIT

/*
 * Finds the 4 KiB pages of a shared memory that hold a non-zero byte, with
 * SIMD, and reports them in runs. Its text, assembled with `wasm-tools parse`
 * and `wasm-tools strip -a` (test/machine/nonzero-pages.test.ts checks the
 * bytes against it):
 *
 * (module
 *   (import "env" "memory" (memory 0 65536 shared))
 *   (import "env" "run" (func $run (param i32 i32)))
 *   (func (export "scan") (param $length i32)
 *     (local $page i32) (local $at i32) (local $end i32) (local $start i32) (local $in_run i32)
 *     (block $done
 *       (loop $pages
 *         (br_if $done (i32.ge_u (local.get $page) (local.get $length)))
 *         (local.set $at (local.get $page))
 *         (local.set $end (i32.add (local.get $page) (i32.const 4096)))
 *         (block $zero
 *           (block $nonzero
 *             (loop $words
 *               (br_if $zero (i32.ge_u (local.get $at) (local.get $end)))
 *               (br_if $nonzero
 *                 (v128.any_true
 *                   (v128.or
 *                     (v128.or (v128.load (local.get $at)) (v128.load offset=16 (local.get $at)))
 *                     (v128.or (v128.load offset=32 (local.get $at)) (v128.load offset=48 (local.get $at))))))
 *               (local.set $at (i32.add (local.get $at) (i32.const 64)))
 *               (br $words)))
 *           (if (i32.eqz (local.get $in_run))
 *             (then (local.set $start (local.get $page)) (local.set $in_run (i32.const 1))))
 *           (local.set $page (local.get $end))
 *           (br $pages))
 *         (if (local.get $in_run)
 *           (then
 *             (call $run (local.get $start) (i32.sub (local.get $page) (local.get $start)))
 *             (local.set $in_run (i32.const 0))))
 *         (local.set $page (local.get $end))
 *         (br $pages)))
 *     (if (local.get $in_run)
 *       (then (call $run (local.get $start) (i32.sub (local.get $length) (local.get $start)))))))
 */
export const NONZERO_PAGES_WASM =
  "AGFzbQEAAAABCgJgAn9/AGABfwACHAIDZW52Bm1lbW9yeQIDAICABANlbnYDcnVuAAADAgEBBwgBBHNjYW4AAQqWAQGTAQEFfwJAA0AgASAATw0BIAEhAiABQYAgaiEDAkACQANAIAIgA08NAiAC/QAEACAC/QAEEP1QIAL9AAQgIAL9AAQw/VD9UP1TDQEgAkHAAGohAgwACwsgBUUEQCABIQRBASEFCyADIQEMAQsgBQRAIAQgASAEaxAAQQAhBQsgAyEBDAALCyAFBEAgBCAAIARrEAALCw==";

const PAGE = 4096;

let scanner: WebAssembly.Module | null | undefined;

/**
 * Calls run(start, length) for each run of 4 KiB pages in the first length
 * bytes of memory that hold a non-zero byte, in order. Pages that were never
 * written stay untouched: reading them maps no memory. Returns false, having
 * called nothing, where the engine lacks SIMD.
 */
export function for_nonzero_pages(
  memory: WebAssembly.Memory,
  length: number,
  run: (start: number, length: number) => void,
): boolean {
  if (scanner === undefined) {
    try {
      scanner = new WebAssembly.Module(
        Uint8Array.from(atob(NONZERO_PAGES_WASM), (c) => c.charCodeAt(0)),
      );
    } catch {
      scanner = null;
    }
  }
  if (!scanner || length % PAGE !== 0 || length > memory.buffer.byteLength) return false;
  const instance = new WebAssembly.Instance(scanner, { env: { memory, run } });
  (instance.exports.scan as (length: number) => void)(length);
  return true;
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
  if (
    !for_nonzero_pages(source, length, (start, run) =>
      destination.set(from.subarray(start, start + run), start),
    )
  ) {
    destination.set(from);
  }
}
