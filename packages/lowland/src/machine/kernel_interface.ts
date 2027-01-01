// SPDX-License-Identifier: MIT

// Only the page needs the check, so workers import nothing but types from here.

import type { UserWord } from "./wasm.ts";
import { read_wasm_interface } from "./wasm_binary.ts";

/**
 * What the library provides to the kernel. The types of `Imports` and the check
 * of a kernel both come from this. A `word` is a user word: i32 or i64.
 */
const IMPORTS = {
  env: { memory: "memory" },
  boot: {
    get_devicetree: "(buf: i32, size: i32) -> i32",
    get_initramfs: "(buf: i32, size: i32) -> i32",
    get_initrd: "(buf: i32, size: i32) -> i32",
  },
  kernel: {
    breakpoint: "() -> void",
    halt_worker: "() -> void",
    /** Reports that the whole machine ended, rather than only this worker. */
    terminate_machine: "(reason: i32) -> void",
    boot_console_write: "(msg: i32, len: i32) -> void",
    boot_console_close: "() -> void",
    /** Unix time in nanoseconds, monotonically advancing during this session. */
    get_now_nsec: "() -> i64",
    /** The host's wall clock in milliseconds, which keeps going while it sleeps. */
    get_wall_msec: "() -> f64",
    get_stacktrace: "(buf: i32, size: i32) -> void",
    /** `wait` is a struct wasm_spawn_wait for COPY and EXEC, else 0. */
    spawn_worker:
      "(fn: i32, arg: i32, comm: i32, comm_len: i32, user_memory: i32, wait: i32) -> i32",
    run_on_main: "(fn: i32, arg: i32) -> void",
  },
  user: {
    compile_begin: "(size: i32) -> i32",
    compile_write: "(buf: i32, offset: i32, size: i32) -> i32",
    compile_end: "(maximum_memory_pages: i32) -> i32",
    compile_abort: "() -> void",
    /**
     * Starts the successor spawned for the compiled image, then ends this
     * worker without returning.
     */
    exec_handoff: "() -> void",
    /**
     * For an exec in place: allocates and instantiates the compiled image in
     * this worker, then replaces this worker's image with it.
     */
    exec_prepare: "() -> i32",
    exec_instantiate: "() -> void",
    /**
     * Abandons the user stack after an exec in place replaced the instance.
     * Never returns.
     */
    unwind: "() -> void",
    /** Returns 1 when unwind() ended the call, so the kernel enters the new image. */
    call: "() -> i32",
    switch_entry: "(fn: word, arg: word) -> void",
    /** Returns WASM_HANDLER_ESCAPED if the handler left through an exception. */
    call_signal_handler: "(fn: word, sig: i32) -> i32",
    /**
     * Returns WASM_HANDLER_ESCAPED if the handler left through an exception,
     * and otherwise the result of its siginfo copy.
     */
    call_siginfo_handler: "(trampoline: word, fn: word, sig: i32) -> i32",
    /** Throws the exception a signal handler escaped with. */
    rethrow: "() -> void",
    read: "(to: i32, from: i32, n: i32) -> i32",
    write: "(to: i32, from: i32, n: i32) -> i32",
    write_zeroes: "(to: i32, n: i32) -> i32",
    /** The user memory's size in 64 KiB pages, or 0 without one. */
    memory_size: "() -> i32",
    /** Writes an aligned value of 1, 2 or 4 bytes in one access. */
    put: "(to: i32, value: i32, size: i32) -> i32",
    /** Reads an aligned value of 1, 2 or 4 bytes in one access. */
    get: "(value: i32, from: i32, size: i32) -> i32",
    futex_atomic_op: "(oldval: i32, uaddr: i32, op: i32, oparg: i32) -> i32",
    futex_atomic_cmpxchg: "(oldval: i32, uaddr: i32, expected: i32, replacement: i32) -> i32",
  },
  virtio: {
    set_features: "(dev: i32, features: i64) -> void",

    setup: "(dev: i32, config_irq: i32, config_addr: i32, config_len: i32) -> void",
    /** `done` is a guest word set to 1 once the device has finished with guest memory. */
    reset: "(dev: i32, done: i32) -> void",

    enable_vring: "(dev: i32, vq: i32, size: i32, desc_addr: i32, irq: i32) -> void",
    disable_vring: "(dev: i32, vq: i32) -> void",

    notify: "(dev: i32, vq: i32) -> void",
  },
} as const;

/** What the library needs from the kernel, and the types of `Instance`. */
const EXPORTS = {
  __indirect_function_table: "table",
  boot: "() -> void",
  trigger_irq: "(irq: i32) -> void",
  // Linked directly into each user instance as linux.syscall, so a syscall
  // never passes through JS. The number, every argument slot and the result
  // are user words.
  syscall:
    "(nr: word, arg0: word, arg1: word, arg2: word, arg3: word, arg4: word, arg5: word) -> word",
  get_thread_area: "() -> word",
  copy_siginfo: "(to: word) -> i32",
  clear_siginfo: "() -> void",
} as const;

interface Values {
  i32: number;
  i64: bigint;
  f64: number;
  word: UserWord;
  void: void;
}

type Parameters<Text> = Text extends ""
  ? []
  : Text extends `${string}: ${infer Type extends keyof Values}, ${infer Rest}`
    ? [Values[Type], ...Parameters<Rest>]
    : Text extends `${string}: ${infer Type extends keyof Values}`
      ? [Values[Type]]
      : never;

type Extern<Text> = Text extends "memory"
  ? WebAssembly.Memory
  : Text extends "table"
    ? WebAssembly.Table
    : Text extends `(${infer Types}) -> ${infer Result extends keyof Values}`
      ? (...args: Parameters<Types>) => Values[Result]
      : never;

type Externs<Table> = { -readonly [Name in keyof Table]: Extern<Table[Name]> };

export type Imports = {
  [Module in keyof typeof IMPORTS]: Externs<(typeof IMPORTS)[Module]>;
};

export interface Instance extends WebAssembly.Instance {
  exports: Externs<typeof EXPORTS>;
}

/** Whether a type of the tables above is `actual`, a type that wasm_binary.ts read. */
function is_type(expected: string, actual: string) {
  const types = expected.replace(/\w+: |[() ]|void/g, "");
  return ["i32", "i64"].some((word) => types.replaceAll("word", word) === actual);
}

/**
 * Throws unless a kernel imports only what the library provides, exports what
 * it needs, and agrees on every signature. It cannot tell if a function with
 * the same signature changed its meaning.
 */
export function check_kernel(bytes: Uint8Array): void {
  const kernel = read_wasm_interface(bytes);
  const problems: string[] = [];
  const provided = new Map(
    Object.entries(IMPORTS).flatMap(([module, functions]) =>
      Object.entries<string>(functions).map(([name, type]) => [`${module}.${name}`, type]),
    ),
  );
  for (const { name, type } of kernel.imports) {
    const expected = provided.get(name);
    if (!expected) problems.push(`it imports ${name}, which the library does not provide`);
    else if (!is_type(expected, type))
      problems.push(`it imports ${name} as ${type}, not ${expected}`);
  }
  const exported = new Map(kernel.exports.map(({ name, type }) => [name, type]));
  for (const [name, expected] of Object.entries(EXPORTS)) {
    const type = exported.get(name);
    if (!type) problems.push(`it does not export ${name}`);
    else if (!is_type(expected, type))
      problems.push(`it exports ${name} as ${type}, not ${expected}`);
  }
  if (problems.length > 0) {
    throw new Error(
      `this kernel does not fit this version of lowland. Build it from the exact commit of tombl/linux that this version uses:\n- ${problems.join("\n- ")}`,
    );
  }
}
