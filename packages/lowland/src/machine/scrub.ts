// SPDX-License-Identifier: MIT

import { outlive_instance } from "./instances.ts";
import { nonzero_runs } from "./nonzero-pages.ts";

/*
 * (module
 *   (import "user" "memory" (memory 0 65536 shared))
 *   (func (export "scrub")
 *     (local $page i32) (local $pages i32) (local $p i32) (local $q i32) (local $i i32)
 *     (local $any v128)
 *     (local.set $pages (i32.shl (memory.size) (i32.const 4)))
 *     (block $done
 *       (loop $next
 *         (br_if $done (i32.ge_u (local.get $page) (local.get $pages)))
 *         (local.set $p (i32.shl (local.get $page) (i32.const 12)))
 *         (local.set $i (i32.const 0))
 *         ;; Read the page 64 bytes at a time, up to its first non-zero byte.
 *         (loop $scan
 *           (local.set $q (i32.add (local.get $p) (local.get $i)))
 *           (local.set $any
 *             (v128.or
 *               (v128.or (v128.load (local.get $q)) (v128.load offset=16 (local.get $q)))
 *               (v128.or (v128.load offset=32 (local.get $q)) (v128.load offset=48 (local.get $q)))))
 *           (local.set $i (i32.add (local.get $i) (i32.const 64)))
 *           (br_if $scan
 *             (i32.and (i32.lt_u (local.get $i) (i32.const 4096))
 *                      (i32.eqz (v128.any_true (local.get $any))))))
 *         (if (v128.any_true (local.get $any))
 *           (then (memory.fill (local.get $p) (i32.const 0) (i32.const 4096))))
 *         (local.set $page (i32.add (local.get $page) (i32.const 1)))
 *         (br $next)))))
 */
const SCRUB = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00, 0x02, 0x13,
  0x01, 0x04, 0x75, 0x73, 0x65, 0x72, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x03, 0x00,
  0x80, 0x80, 0x04, 0x03, 0x02, 0x01, 0x00, 0x07, 0x09, 0x01, 0x05, 0x73, 0x63, 0x72, 0x75, 0x62,
  0x00, 0x00, 0x0a, 0x81, 0x01, 0x01, 0x7f, 0x02, 0x05, 0x7f, 0x01, 0x7b, 0x3f, 0x00, 0x41, 0x04,
  0x74, 0x21, 0x01, 0x02, 0x40, 0x03, 0x40, 0x20, 0x00, 0x20, 0x01, 0x4f, 0x0d, 0x01, 0x20, 0x00,
  0x41, 0x0c, 0x74, 0x21, 0x02, 0x41, 0x00, 0x21, 0x04, 0x03, 0x40, 0x20, 0x02, 0x20, 0x04, 0x6a,
  0x21, 0x03, 0x20, 0x03, 0xfd, 0x00, 0x04, 0x00, 0x20, 0x03, 0xfd, 0x00, 0x04, 0x10, 0xfd, 0x50,
  0x20, 0x03, 0xfd, 0x00, 0x04, 0x20, 0x20, 0x03, 0xfd, 0x00, 0x04, 0x30, 0xfd, 0x50, 0xfd, 0x50,
  0x21, 0x05, 0x20, 0x04, 0x41, 0xc0, 0x00, 0x6a, 0x21, 0x04, 0x20, 0x04, 0x41, 0x80, 0x20, 0x49,
  0x20, 0x05, 0xfd, 0x53, 0x45, 0x71, 0x0d, 0x00, 0x0b, 0x20, 0x05, 0xfd, 0x53, 0x04, 0x40, 0x20,
  0x02, 0x41, 0x00, 0x41, 0x80, 0x20, 0xfc, 0x0b, 0x00, 0x0b, 0x20, 0x00, 0x41, 0x01, 0x6a, 0x21,
  0x00, 0x0c, 0x00, 0x0b, 0x0b, 0x0b,
]);

/** Null where the engine lacks Wasm SIMD. */
let scrub_module: WebAssembly.Module | null | undefined;
// Weak on both sides: outlive_instance() holds the memory for as long as the
// instance lives, which the memory must not hold in turn.
const scrubs = new WeakMap<WebAssembly.Memory, WeakRef<() => void>>();

/**
 * Zeroes every 4 KiB page of a shared memory that holds a non-zero byte, so
 * that the memory reads as zero like a new one. Pages that were never
 * written stay untouched: reading them maps no memory. An 8 MiB memory
 * takes about 0.1 ms in Wasm, several times less than in JS.
 */
export function zero_memory(memory: WebAssembly.Memory): void {
  if (scrub_module === undefined) {
    scrub_module = WebAssembly.validate(SCRUB) ? new WebAssembly.Module(SCRUB) : null;
  }
  if (!scrub_module) return zero_memory_in_js(memory);
  let scrub = scrubs.get(memory)?.deref();
  if (!scrub) {
    const instance = new WebAssembly.Instance(scrub_module, { user: { memory } });
    outlive_instance(instance, memory);
    scrub = instance.exports.scrub as () => void;
    scrubs.set(memory, new WeakRef(scrub));
  }
  scrub();
}

/** zero_memory() without Wasm SIMD. */
export function zero_memory_in_js(memory: WebAssembly.Memory): void {
  memory.grow(0);
  const bytes = new Uint8Array(memory.buffer);
  for (const [start, run] of nonzero_runs(memory, bytes.length)) bytes.fill(0, start, start + run);
}
