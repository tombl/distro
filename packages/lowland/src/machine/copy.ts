// SPDX-License-Identifier: MIT

/*
 * The kernel's copies to and from the user memory a worker hosts: the
 * user.read, user.write, user.write_zeroes, user.put and user.get imports, which
 * every syscall that passes a buffer, a struct or a pointer to a value calls. They start in JS. Where the engine
 * supports multi-memory, a user memory that keeps copying gets a small
 * module that imports both memories and copies with memory.copy and
 * memory.fill, so a copy no longer leaves Wasm.
 *
 * A kernel instance's imports are fixed when it is made, and a worker's user
 * memory changes when it execs in place. So the kernel imports the copies
 * from a trampoline module that calls through a table, and the table holds
 * either the JS copies, re-exported from a shim module because a table holds
 * only Wasm functions, or the direct copies for the current user memory.
 */

import { outlive_instance } from "./instances.ts";

type ReadWrite = (to: number, from: number, n: number) => number;
type WriteZeroes = (to: number, n: number) => number;
type Put = (to: number, value: number, size: number) => number;
type Get = (value: number, from: number, size: number) => number;

/**
 * Copies between kernel and user memory. Each returns the bytes it did not
 * copy. put and get access an aligned value of 1, 2 or 4 bytes whole, where
 * the copies may be in parts, and return 0 or -EFAULT.
 */
export interface UserCopies {
  read: ReadWrite;
  write: ReadWrite;
  write_zeroes: WriteZeroes;
  put: Put;
  get: Get;
}

/*
 * (module
 *   (import "kernel" "memory" (memory $k 0 65536 shared))
 *   (import "user" "memory" (memory $u 0 65536 shared))
 *   ;; How many of the n bytes at a lie below size.
 *   (func $extent (param $size i64) (param $a i32) (param $n i32) (result i32)
 *     (local $a64 i64)
 *     (local.set $a64 (i64.extend_i32_u (local.get $a)))
 *     (if (result i32) (i64.lt_u (local.get $a64) (local.get $size))
 *       (then
 *         (if (result i32) (i64.lt_u (i64.extend_i32_u (local.get $n))
 *                                    (i64.sub (local.get $size) (local.get $a64)))
 *           (then (local.get $n))
 *           (else (i32.wrap_i64 (i64.sub (local.get $size) (local.get $a64))))))
 *       (else (i32.const 0))))
 *   (func (export "read") (param $to i32) (param $from i32) (param $n i32) (result i32)
 *     (local $c i32)
 *     (local.set $c (call $extent (i64.shl (i64.extend_i32_u (memory.size $u)) (i64.const 16))
 *                                 (local.get $from) (local.get $n)))
 *     ;; Even an empty memory.copy traps past the end of a memory.
 *     (if (i32.eqz (local.get $c)) (then (return (local.get $n))))
 *     (if (i64.gt_u (i64.add (i64.extend_i32_u (local.get $to)) (i64.extend_i32_u (local.get $c)))
 *                   (i64.shl (i64.extend_i32_u (memory.size $k)) (i64.const 16)))
 *       (then (return (local.get $n))))
 *     (memory.copy $k $u (local.get $to) (local.get $from) (local.get $c))
 *     (i32.sub (local.get $n) (local.get $c)))
 *   (func (export "write") (param $to i32) (param $from i32) (param $n i32) (result i32)
 *     (local $c i32)
 *     (local.set $c (call $extent (i64.shl (i64.extend_i32_u (memory.size $u)) (i64.const 16))
 *                                 (local.get $to) (local.get $n)))
 *     (if (i32.eqz (local.get $c)) (then (return (local.get $n))))
 *     (if (i64.gt_u (i64.add (i64.extend_i32_u (local.get $from)) (i64.extend_i32_u (local.get $c)))
 *                   (i64.shl (i64.extend_i32_u (memory.size $k)) (i64.const 16)))
 *       (then (return (local.get $n))))
 *     (memory.copy $u $k (local.get $to) (local.get $from) (local.get $c))
 *     (i32.sub (local.get $n) (local.get $c)))
 *   (func (export "write_zeroes") (param $to i32) (param $n i32) (result i32)
 *     (local $c i32)
 *     (local.set $c (call $extent (i64.shl (i64.extend_i32_u (memory.size $u)) (i64.const 16))
 *                                 (local.get $to) (local.get $n)))
 *     (if (i32.eqz (local.get $c)) (then (return (local.get $n))))
 *     (memory.fill $u (local.get $to) (i32.const 0) (local.get $c))
 *     (i32.sub (local.get $n) (local.get $c)))
 *   ;; Whether a is the address of an aligned value: then all of it is in memory.
 *   (func $value (param $a i32) (param $size i32) (result i32)
 *     (i32.and
 *       (i32.eqz (i32.and (local.get $a) (i32.sub (local.get $size) (i32.const 1))))
 *       (i32.lt_u (i32.shr_u (local.get $a) (i32.const 16)) (memory.size $u))))
 *   (func (export "put") (param $to i32) (param $value i32) (param $size i32) (result i32)
 *     (if (i32.eqz (call $value (local.get $to) (local.get $size)))
 *       (then (return (i32.const -14))))
 *     (if (i32.eq (local.get $size) (i32.const 4))
 *       (then (i32.atomic.store $u (local.get $to) (local.get $value)))
 *       (else (if (i32.eq (local.get $size) (i32.const 2))
 *         (then (i32.atomic.store16 $u (local.get $to) (local.get $value)))
 *         (else (i32.atomic.store8 $u (local.get $to) (local.get $value))))))
 *     (i32.const 0))
 *   (func (export "get") (param $value i32) (param $from i32) (param $size i32) (result i32)
 *     (if (i32.eqz (call $value (local.get $from) (local.get $size)))
 *       (then (return (i32.const -14))))
 *     (i32.store $k (local.get $value)
 *       (if (result i32) (i32.eq (local.get $size) (i32.const 4))
 *         (then (i32.atomic.load $u (local.get $from)))
 *         (else (if (result i32) (i32.eq (local.get $size) (i32.const 2))
 *           (then (i32.atomic.load16_u $u (local.get $from)))
 *           (else (i32.atomic.load8_u $u (local.get $from)))))))
 *     (i32.const 0)))
 */
const DIRECT = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x15, 0x03, 0x60, 0x03, 0x7e, 0x7f, 0x7f,
  0x01, 0x7f, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x01, 0x7f, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x02,
  0x27, 0x02, 0x06, 0x6b, 0x65, 0x72, 0x6e, 0x65, 0x6c, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79,
  0x02, 0x03, 0x00, 0x80, 0x80, 0x04, 0x04, 0x75, 0x73, 0x65, 0x72, 0x06, 0x6d, 0x65, 0x6d, 0x6f,
  0x72, 0x79, 0x02, 0x03, 0x00, 0x80, 0x80, 0x04, 0x03, 0x08, 0x07, 0x00, 0x01, 0x01, 0x02, 0x02,
  0x01, 0x01, 0x07, 0x2b, 0x05, 0x04, 0x72, 0x65, 0x61, 0x64, 0x00, 0x01, 0x05, 0x77, 0x72, 0x69,
  0x74, 0x65, 0x00, 0x02, 0x0c, 0x77, 0x72, 0x69, 0x74, 0x65, 0x5f, 0x7a, 0x65, 0x72, 0x6f, 0x65,
  0x73, 0x00, 0x03, 0x03, 0x70, 0x75, 0x74, 0x00, 0x05, 0x03, 0x67, 0x65, 0x74, 0x00, 0x06, 0x0a,
  0xe5, 0x02, 0x07, 0x29, 0x01, 0x01, 0x7e, 0x20, 0x01, 0xad, 0x21, 0x03, 0x20, 0x03, 0x20, 0x00,
  0x54, 0x04, 0x7f, 0x20, 0x02, 0xad, 0x20, 0x00, 0x20, 0x03, 0x7d, 0x54, 0x04, 0x7f, 0x20, 0x02,
  0x05, 0x20, 0x00, 0x20, 0x03, 0x7d, 0xa7, 0x0b, 0x05, 0x41, 0x00, 0x0b, 0x0b, 0x3e, 0x01, 0x01,
  0x7f, 0x3f, 0x01, 0xad, 0x42, 0x10, 0x86, 0x20, 0x01, 0x20, 0x02, 0x10, 0x00, 0x21, 0x03, 0x20,
  0x03, 0x45, 0x04, 0x40, 0x20, 0x02, 0x0f, 0x0b, 0x20, 0x00, 0xad, 0x20, 0x03, 0xad, 0x7c, 0x3f,
  0x00, 0xad, 0x42, 0x10, 0x86, 0x56, 0x04, 0x40, 0x20, 0x02, 0x0f, 0x0b, 0x20, 0x00, 0x20, 0x01,
  0x20, 0x03, 0xfc, 0x0a, 0x00, 0x01, 0x20, 0x02, 0x20, 0x03, 0x6b, 0x0b, 0x3e, 0x01, 0x01, 0x7f,
  0x3f, 0x01, 0xad, 0x42, 0x10, 0x86, 0x20, 0x00, 0x20, 0x02, 0x10, 0x00, 0x21, 0x03, 0x20, 0x03,
  0x45, 0x04, 0x40, 0x20, 0x02, 0x0f, 0x0b, 0x20, 0x01, 0xad, 0x20, 0x03, 0xad, 0x7c, 0x3f, 0x00,
  0xad, 0x42, 0x10, 0x86, 0x56, 0x04, 0x40, 0x20, 0x02, 0x0f, 0x0b, 0x20, 0x00, 0x20, 0x01, 0x20,
  0x03, 0xfc, 0x0a, 0x01, 0x00, 0x20, 0x02, 0x20, 0x03, 0x6b, 0x0b, 0x29, 0x01, 0x01, 0x7f, 0x3f,
  0x01, 0xad, 0x42, 0x10, 0x86, 0x20, 0x00, 0x20, 0x01, 0x10, 0x00, 0x21, 0x02, 0x20, 0x02, 0x45,
  0x04, 0x40, 0x20, 0x01, 0x0f, 0x0b, 0x20, 0x00, 0x41, 0x00, 0x20, 0x02, 0xfc, 0x0b, 0x01, 0x20,
  0x01, 0x20, 0x02, 0x6b, 0x0b, 0x14, 0x00, 0x20, 0x00, 0x20, 0x01, 0x41, 0x01, 0x6b, 0x71, 0x45,
  0x20, 0x00, 0x41, 0x10, 0x76, 0x3f, 0x01, 0x49, 0x71, 0x0b, 0x3e, 0x00, 0x20, 0x00, 0x20, 0x02,
  0x10, 0x04, 0x45, 0x04, 0x40, 0x41, 0x72, 0x0f, 0x0b, 0x20, 0x02, 0x41, 0x04, 0x46, 0x04, 0x40,
  0x20, 0x00, 0x20, 0x01, 0xfe, 0x17, 0x42, 0x01, 0x00, 0x05, 0x20, 0x02, 0x41, 0x02, 0x46, 0x04,
  0x40, 0x20, 0x00, 0x20, 0x01, 0xfe, 0x1a, 0x41, 0x01, 0x00, 0x05, 0x20, 0x00, 0x20, 0x01, 0xfe,
  0x19, 0x40, 0x01, 0x00, 0x0b, 0x0b, 0x41, 0x00, 0x0b, 0x3d, 0x00, 0x20, 0x01, 0x20, 0x02, 0x10,
  0x04, 0x45, 0x04, 0x40, 0x41, 0x72, 0x0f, 0x0b, 0x20, 0x00, 0x20, 0x02, 0x41, 0x04, 0x46, 0x04,
  0x7f, 0x20, 0x01, 0xfe, 0x10, 0x42, 0x01, 0x00, 0x05, 0x20, 0x02, 0x41, 0x02, 0x46, 0x04, 0x7f,
  0x20, 0x01, 0xfe, 0x13, 0x41, 0x01, 0x00, 0x05, 0x20, 0x01, 0xfe, 0x12, 0x40, 0x01, 0x00, 0x0b,
  0x0b, 0x36, 0x02, 0x00, 0x41, 0x00, 0x0b,
]);

/*
 * (module
 *   (type $copy (func (param i32 i32 i32) (result i32)))
 *   (type $zero (func (param i32 i32) (result i32)))
 *   (import "copy" "table" (table 5 funcref))
 *   (func (export "read") (type $copy)
 *     (call_indirect (type $copy) (local.get 0) (local.get 1) (local.get 2) (i32.const 0)))
 *   (func (export "write") (type $copy)
 *     (call_indirect (type $copy) (local.get 0) (local.get 1) (local.get 2) (i32.const 1)))
 *   (func (export "write_zeroes") (type $zero)
 *     (call_indirect (type $zero) (local.get 0) (local.get 1) (i32.const 2)))
 *   (func (export "put") (type $copy)
 *     (call_indirect (type $copy) (local.get 0) (local.get 1) (local.get 2) (i32.const 3)))
 *   (func (export "get") (type $copy)
 *     (call_indirect (type $copy) (local.get 0) (local.get 1) (local.get 2) (i32.const 4))))
 */
const TRAMPOLINE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x0e, 0x02, 0x60, 0x03, 0x7f, 0x7f, 0x7f,
  0x01, 0x7f, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x02, 0x10, 0x01, 0x04, 0x63, 0x6f, 0x70, 0x79,
  0x05, 0x74, 0x61, 0x62, 0x6c, 0x65, 0x01, 0x70, 0x00, 0x05, 0x03, 0x06, 0x05, 0x00, 0x00, 0x01,
  0x00, 0x00, 0x07, 0x2b, 0x05, 0x04, 0x72, 0x65, 0x61, 0x64, 0x00, 0x00, 0x05, 0x77, 0x72, 0x69,
  0x74, 0x65, 0x00, 0x01, 0x0c, 0x77, 0x72, 0x69, 0x74, 0x65, 0x5f, 0x7a, 0x65, 0x72, 0x6f, 0x65,
  0x73, 0x00, 0x02, 0x03, 0x70, 0x75, 0x74, 0x00, 0x03, 0x03, 0x67, 0x65, 0x74, 0x00, 0x04, 0x0a,
  0x45, 0x05, 0x0d, 0x00, 0x20, 0x00, 0x20, 0x01, 0x20, 0x02, 0x41, 0x00, 0x11, 0x00, 0x00, 0x0b,
  0x0d, 0x00, 0x20, 0x00, 0x20, 0x01, 0x20, 0x02, 0x41, 0x01, 0x11, 0x00, 0x00, 0x0b, 0x0b, 0x00,
  0x20, 0x00, 0x20, 0x01, 0x41, 0x02, 0x11, 0x01, 0x00, 0x0b, 0x0d, 0x00, 0x20, 0x00, 0x20, 0x01,
  0x20, 0x02, 0x41, 0x03, 0x11, 0x00, 0x00, 0x0b, 0x0d, 0x00, 0x20, 0x00, 0x20, 0x01, 0x20, 0x02,
  0x41, 0x04, 0x11, 0x00, 0x00, 0x0b,
]);

/*
 * (module
 *   (import "js" "read" (func $read (param i32 i32 i32) (result i32)))
 *   (import "js" "write" (func $write (param i32 i32 i32) (result i32)))
 *   (import "js" "write_zeroes" (func $write_zeroes (param i32 i32) (result i32)))
 *   (import "js" "put" (func $put (param i32 i32 i32) (result i32)))
 *   (import "js" "get" (func $get (param i32 i32 i32) (result i32)))
 *   (export "read" (func $read))
 *   (export "write" (func $write))
 *   (export "write_zeroes" (func $write_zeroes))
 *   (export "put" (func $put))
 *   (export "get" (func $get)))
 */
const SHIM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x0e, 0x02, 0x60, 0x03, 0x7f, 0x7f, 0x7f,
  0x01, 0x7f, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x02, 0x3a, 0x05, 0x02, 0x6a, 0x73, 0x04, 0x72,
  0x65, 0x61, 0x64, 0x00, 0x00, 0x02, 0x6a, 0x73, 0x05, 0x77, 0x72, 0x69, 0x74, 0x65, 0x00, 0x00,
  0x02, 0x6a, 0x73, 0x0c, 0x77, 0x72, 0x69, 0x74, 0x65, 0x5f, 0x7a, 0x65, 0x72, 0x6f, 0x65, 0x73,
  0x00, 0x01, 0x02, 0x6a, 0x73, 0x03, 0x70, 0x75, 0x74, 0x00, 0x00, 0x02, 0x6a, 0x73, 0x03, 0x67,
  0x65, 0x74, 0x00, 0x00, 0x07, 0x2b, 0x05, 0x04, 0x72, 0x65, 0x61, 0x64, 0x00, 0x00, 0x05, 0x77,
  0x72, 0x69, 0x74, 0x65, 0x00, 0x01, 0x0c, 0x77, 0x72, 0x69, 0x74, 0x65, 0x5f, 0x7a, 0x65, 0x72,
  0x6f, 0x65, 0x73, 0x00, 0x02, 0x03, 0x70, 0x75, 0x74, 0x00, 0x03, 0x03, 0x67, 0x65, 0x74, 0x00,
  0x04,
]);

/** Null where the engine lacks multi-memory: the copies stay in JS. */
const direct_module = (() => {
  try {
    return new WebAssembly.Module(DIRECT);
  } catch {
    return null;
  }
})();
const trampoline_module = direct_module && new WebAssembly.Module(TRAMPOLINE);
const shim_module = direct_module && new WebAssembly.Module(SHIM);

/** Whether user copies can bypass JS in this engine. */
export const direct_copies_supported = direct_module !== null;

/**
 * Makes the direct copies between two memories: the same results as the JS
 * copies, for tests to compare. Null without multi-memory.
 */
export function direct_copies(
  kernel_memory: WebAssembly.Memory,
  user_memory: WebAssembly.Memory,
): UserCopies | null {
  if (!direct_module) return null;
  const instance = new WebAssembly.Instance(direct_module, {
    kernel: { memory: kernel_memory },
    user: { memory: user_memory },
  });
  outlive_instance(instance, kernel_memory, user_memory);
  return instance.exports as unknown as UserCopies;
}

/*
 * The JS copies run for a user memory's first copies: making the direct
 * copies costs about as much as a hundred JS copies, more than a short-lived
 * process makes in all.
 */
const DIRECT_AFTER_COPIES = 16;

/** The copy imports of one kernel instance. */
export class KernelCopies {
  /** What the kernel instance imports to reach user memory. */
  readonly imports: UserCopies;
  readonly #kernel_memory: WebAssembly.Memory;
  readonly #table: WebAssembly.Table;
  readonly #shim: UserCopies;
  #js: UserCopies | null = null;
  #copies = 0;

  /** Null where the engine lacks multi-memory. Copies start once bound. */
  static create(kernel_memory: WebAssembly.Memory): KernelCopies | null {
    return direct_module ? new KernelCopies(kernel_memory) : null;
  }

  private constructor(kernel_memory: WebAssembly.Memory) {
    this.#kernel_memory = kernel_memory;
    this.#table = new WebAssembly.Table({ initial: 5, element: "anyfunc" });
    this.imports = new WebAssembly.Instance(trampoline_module!, {
      copy: { table: this.#table },
    }).exports as unknown as UserCopies;
    this.#shim = new WebAssembly.Instance(shim_module!, {
      js: {
        read: (to: number, from: number, n: number) => this.#js!.read(to, from, n),
        write: (to: number, from: number, n: number) => this.#js!.write(to, from, n),
        write_zeroes: (to: number, n: number) => this.#js!.write_zeroes(to, n),
        put: (to: number, value: number, size: number) => this.#js!.put(to, value, size),
        get: (value: number, from: number, size: number) => this.#js!.get(value, from, size),
      },
    }).exports as unknown as UserCopies;
    this.reset();
  }

  /** Copies with a task's JS copies, from its user memory's first copy. */
  bind(js: UserCopies): void {
    this.#js = js;
    this.reset();
  }

  /** Lets go of the task's copies and the user memory of its direct copies. */
  unbind(): void {
    this.#js = null;
    this.reset();
  }

  #install(copies: UserCopies): void {
    this.#table.set(0, copies.read);
    this.#table.set(1, copies.write);
    this.#table.set(2, copies.write_zeroes);
    this.#table.set(3, copies.put);
    this.#table.set(4, copies.get);
  }

  /**
   * Goes back to the JS copies, for a new user memory: the direct copies
   * hold the old one.
   */
  reset(): void {
    this.#copies = 0;
    this.#install(this.#shim);
  }

  /** Called by each JS copy, with the user memory it copied with. */
  copied(user_memory: WebAssembly.Memory): void {
    if (++this.#copies !== DIRECT_AFTER_COPIES) return;
    let direct: UserCopies | null;
    try {
      direct = direct_copies(this.#kernel_memory, user_memory);
    } catch {
      // A memory the module cannot import, such as a larger one, keeps
      // the JS copies.
      return;
    }
    if (direct) this.#install(direct);
  }
}
