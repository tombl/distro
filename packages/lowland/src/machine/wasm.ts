// SPDX-License-Identifier: MIT

import { platform } from "../platform.ts";
import trap from "./trap.wat.ts";

export interface Instance extends WebAssembly.Instance {
  exports: {
    __indirect_function_table: WebAssembly.Table;
    boot(): void;
    trigger_irq(irq: number): void;
  };
}

/** Modules, by the kernel's names for them. */
export type Modules = Map<number, WebAssembly.Module>;

/** Those of the modules that `find` has. */
export function pick_modules(
  handles: Iterable<number>,
  find: (handle: number) => WebAssembly.Module | undefined,
): Modules {
  const modules: Modules = new Map();
  for (const handle of handles) {
    const module = find(handle);
    if (module) modules.set(handle, module);
  }
  return modules;
}

/** What a worker's user code runs in. The threads of a process share the memory. */
export interface UserContext {
  /**
   * What fills this worker's function table. The kernel tells each thread's
   * worker on its own what to map, so this is not shared. Threads and forks
   * made here start with a copy.
   */
  modules: Modules;
  memory: WebAssembly.Memory;
  // The JS API cannot recover a memory's maximum after construction.
  maximum_pages: number;
}

/**
 * A pointer or long crossing the user ABI: a number where the user width is
 * i32, and a bigint where it is i64.
 */
export type UserWord = number | bigint;

/** Converts a user word, such as a function table index, to a number. */
export function user_word_number(word: UserWord): number {
  return typeof word === "bigint" ? Number(word) : word >>> 0;
}

/**
 * Allocates a shared memory, halving the maximum whenever the engine refuses
 * to reserve that much address space, degrading as far as the initial size.
 */
export function allocate_shared_memory(
  initial_pages: number,
  preferred_maximum_pages: number,
): { memory: WebAssembly.Memory; maximum_pages: number } {
  let maximum_pages = preferred_maximum_pages;
  for (;;) {
    try {
      return {
        memory: new WebAssembly.Memory({
          initial: initial_pages,
          maximum: maximum_pages,
          shared: true,
        }),
        maximum_pages,
      };
    } catch (error) {
      const smaller_maximum = Math.max(initial_pages, Math.floor(maximum_pages / 2));
      if (!(error instanceof RangeError) || smaller_maximum >= maximum_pages) {
        throw error;
      }
      maximum_pages = smaller_maximum;
    }
  }
}

/*
 * Read memory.buffer immediately before constructing a view so growth in
 * another worker is visible. Turn invalid bounds and host exceptions into an
 * ordinary failure result for kernel copy helpers.
 *
 * Omitting length returns the remainder of the current memory. Fork uses this
 * to derive the child's initial page count and bytes from the same view.
 */
export function memory_bytes(
  memory: WebAssembly.Memory,
  address: number,
  length?: number,
): Uint8Array<ArrayBufferLike> | null {
  try {
    return new Uint8Array(memory.buffer, address, length);
  } catch {
    return null;
  }
}

/** Values for the kernel.spawn_worker guest/host ABI. */
export const UserMemory = {
  /** A kernel thread, with no user context. */
  None: 0,
  /** A CLONE_VM thread, sharing the spawning worker's user context. */
  Share: 1,
  /** A fork, snapshotting the spawning worker's user context. */
  Copy: 2,
  /** The spawning worker's successor, running the image it is execing. */
  Exec: 3,
  /** A CLONE_VM process, which is likely to exec soon. */
  Borrow: 4,
} as const;

/** Values for the kernel.spawn_worker guest/host ABI. */
export type UserMemory = (typeof UserMemory)[keyof typeof UserMemory];

/** What the kernel offers a program, from enum wasm_offer_kind in asm/wasm_imports.h. */
export const OfferKind = {
  /** The kernel function in a slot of the kernel's table. */
  Function: 0,
  /** The program's memory. */
  Memory: 1,
  /** The thread's function table. */
  Table: 2,
  /** A global that holds a number. */
  Number: 3,
  /** A mutable global that all code in a thread shares, by number. */
  Global: 4,
  /** An exception tag, likewise. */
  Tag: 5,
} as const;

/** Values for the kernel.terminate_machine guest/host ABI. */
export const MachineTerminationReason = {
  Clean: 0,
  Panic: 1,
  Reboot: 2,
} as const;

/** Values for the kernel.terminate_machine guest/host ABI. */
export type MachineTerminationReason =
  (typeof MachineTerminationReason)[keyof typeof MachineTerminationReason];

export interface Imports {
  env: { memory: WebAssembly.Memory };
  boot: {
    get_devicetree(buf: number, size: number): number;
    get_initramfs(buf: number, size: number): number;
    get_initrd(buf: number, size: number): number;
  };
  kernel: {
    breakpoint(): void;
    halt_worker(): void;
    /** Reports that the whole machine ended, rather than only this worker. */
    terminate_machine(reason: MachineTerminationReason): void;
    boot_console_write(msg: number, len: number): void;
    boot_console_close(): void;
    return_address(_level: number): number;
    /** Unix time in nanoseconds, monotonically advancing during this session. */
    get_now_nsec(): bigint;
    /** The host's wall clock in milliseconds, which keeps going while it sleeps. */
    get_wall_msec(): number;
    get_stacktrace(buf: number, size: number): void;
    spawn_worker(
      fn: number,
      arg: number,
      comm: number,
      comm_len: number,
      user_memory: number,
      /** A struct wasm_worker_wait for COPY and EXEC, else 0. */
      wait: number,
    ): number;
    run_on_main(fn: number, arg: number): void;
    /** Drops a module that the page holds. */
    module_drop(handle: number): void;
    /** The page's name for this worker, which no other worker of the machine gets. */
    worker_id(): number;
    /**
     * Ends a worker, whatever it runs. `wait` is a struct wasm_worker_wait,
     * which completes once none of the worker's code can run any more.
     */
    end_worker(worker: number, wait: number): void;
  };
  user: {
    /**
     * Takes a module's bytes in order, and compiles it once it has them all.
     * `publish`, if not 0, is a struct wasm_publish: the page then holds the
     * module too, and says so there.
     */
    compile(
      handle: number,
      bytes: number,
      offset: number,
      length: number,
      size: number,
      publish: number,
    ): number;
    /** Whether this worker holds a module. */
    module_held(handle: number): number;
    /** Makes the space of an exec in place, which space_enter() enters. */
    space_new(handles: number, count: number, minimum_pages: number, maximum_pages: number): number;
    space_enter(): void;
    /** Drops what an exec that failed made, and ends its successor. */
    space_drop(): void;
    /** Fills the function table, offering the module a list of struct wasm_offer. */
    instantiate(handle: number, table_size: number, offers: number, count: number): number;
    /** Empties slots of the function table. */
    clear(slot: number, slots: number): void;
    /** Lets go of a module that filled slots. */
    module_drop(handle: number): void;
    /**
     * Starts the successor spawned for an exec, then ends this worker without
     * returning.
     */
    exec_handoff(): void;
    /** Abandons the user stack after an exec in place replaced the space. */
    unwind(): never;
    /** Returns 1 when unwind() ended the call, so the kernel enters the new image. */
    call(slot: UserWord, arg: UserWord): number;
    /** Returns WASM_HANDLER_ESCAPED if the handler left through an exception. */
    call_signal_handler(fn: UserWord, sig: number): number;
    call_siginfo_handler(trampoline: UserWord, fn: UserWord, sig: number): number;
    /** Throws the exception a signal handler escaped with. */
    rethrow(): never;
    read(to: number, from: number, n: number): number;
    write(to: number, from: number, n: number): number;
    write_zeroes(to: number, n: number): number;
    /** The user memory's size in 64 KiB pages, or 0 without one. */
    memory_size(): number;
    /** Writes an aligned value of 1, 2 or 4 bytes in one access. */
    put(to: number, value: number, size: number): number;
    /** Reads an aligned value of 1, 2 or 4 bytes in one access. */
    get(value: number, from: number, size: number): number;
    futex_atomic_op(oldval: number, uaddr: number, op: number, oparg: number): number;
    futex_atomic_cmpxchg(
      oldval: number,
      uaddr: number,
      expected: number,
      replacement: number,
    ): number;
  };
  virtio: {
    set_features(dev: number, features: bigint): void;

    setup(dev: number, config_irq: number, config_addr: number, config_len: number): void;
    /** `done` is a guest word set to 1 once the device has finished with guest memory. */
    reset(dev: number, done: number): void;

    enable_vring(dev: number, vq: number, size: number, desc_addr: number, irq: number): void;
    disable_vring(dev: number, vq: number): void;

    notify(dev: number, vq: number): void;
  };
}

// A JS value thrown through a guest built with wasm exception handling can be
// caught by C++ catch (...) or a cleanup pad. A real wasm trap retains its
// uncatchable status when rethrown from a host import.
const halt_trap = new WebAssembly.Instance(new WebAssembly.Module(trap)).exports.trap as () => void;

export function create_halt_error(label: string): WebAssembly.RuntimeError {
  try {
    halt_trap();
  } catch (error) {
    const trap = error as WebAssembly.RuntimeError;
    trap.message = label;
    return trap;
  }
  throw new Error("halt trap returned");
}

export const HALT_KERNEL = create_halt_error("halt kernel");

// Host failures raised while guest frames are on the stack must not resume the
// guest either: rethrow them as traps, keeping the original as the cause.
export function uncatchable(error: unknown): WebAssembly.RuntimeError {
  const trap = create_halt_error(error instanceof Error ? error.message : String(error));
  trap.cause = error;
  return trap;
}

// The kernel reads the clock on every system call, and looking these up each
// time costs more than reading it.
const clock = performance;
const time_origin = performance.timeOrigin;

export function kernel_imports({
  memory,
  spawn_worker,
  boot_console_write,
  boot_console_close,
  terminate_machine,
  run_on_main,
  module_drop,
  worker_id,
  end_worker,
  get_user_context,
  worker_exit,
}: {
  memory: WebAssembly.Memory;
  spawn_worker: (
    fn: number,
    arg: number,
    name: string,
    user_memory: UserMemory,
    user: UserContext | null,
    /** Where a COPY clone or exec successor reports its result. */
    spawn_wait: number | null,
  ) => number;
  boot_console_write: (message: ArrayBuffer) => void;
  boot_console_close: () => void;
  terminate_machine: (reason: MachineTerminationReason) => void;
  run_on_main: (fn: number, arg: number) => void;
  module_drop: (handle: number) => void;
  worker_id: () => number;
  end_worker: (worker: number, wait: number) => void;
  get_user_context: () => UserContext | null;
  /** Ends this worker, whose kernel thread halted. */
  worker_exit: () => void;
}): Imports["kernel"] {
  return {
    breakpoint: () => {
      debugger; // oxlint-disable-line no-debugger
    },
    halt_worker: () => {
      worker_exit();
      throw HALT_KERNEL;
    },
    terminate_machine: (reason) => {
      terminate_machine(reason);
      throw HALT_KERNEL;
    },

    boot_console_write: (msg, len) => {
      const address = msg >>> 0;
      const length = len >>> 0;
      boot_console_write(new Uint8Array(memory.buffer, address, length).slice().buffer);
    },
    boot_console_close,

    return_address: (_level) => {
      return 0;
    },

    get_now_nsec: () => {
      /*
        The more straightforward way to do this is
        `BigInt(Math.round(performance.now() * 1_000_000))`.
        Below is semantically identical but has less floating point
        inaccuracy.
        `performance.now()` has 5μs precision in the browser.
        In server runtimes it has full nanosecond precision, but this code
        rounds to the same 5μs precision.

        WebKit works out the origin from the wall clock on each read. That
        keeps the time right after the computer slept, which stops now().
      */
      const origin = platform.time_origin_moves ? clock.timeOrigin : time_origin;
      return BigInt(Math.round((clock.now() + origin) * 200)) * 5000n;
    },

    // performance.now() can stop while the host sleeps, and this does not.
    get_wall_msec: () => Date.now(),

    get_stacktrace: (buf, size) => {
      const address = buf >>> 0;
      const capacity = size >>> 0;
      // 5 lines: strip Error, strip 4 common lines of stack
      const trace = new TextEncoder().encode(new Error().stack?.split("\n").slice(5).join("\n"));
      if (trace.byteLength > capacity && capacity >= 3) {
        /// 46 = "."
        trace[capacity - 1] = 46;
        trace[capacity - 2] = 46;
        trace[capacity - 3] = 46;
      }
      new Uint8Array(memory.buffer).set(trace.subarray(0, capacity), address);
    },

    spawn_worker: (fn, arg, comm, comm_len, user_memory, wait) => {
      const comm_address = comm >>> 0;
      const comm_length = comm_len >>> 0;
      const name = new TextDecoder().decode(
        new Uint8Array(memory.buffer, comm_address, comm_length).slice(), // copy to transfer to non-shared backing
      );
      switch (user_memory) {
        case UserMemory.None:
          return spawn_worker(fn, arg, name, user_memory, null, null);
        case UserMemory.Exec:
          if (!wait) return -22; // invalid argument
          return spawn_worker(fn, arg, name, user_memory, null, wait >>> 0);
        case UserMemory.Share:
        case UserMemory.Borrow:
        case UserMemory.Copy: {
          const context = get_user_context();
          if (!context) return -22; // invalid argument
          if (user_memory !== UserMemory.Copy) {
            return spawn_worker(fn, arg, name, user_memory, context, null);
          }
          if (!wait) return -22; // invalid argument
          return spawn_worker(fn, arg, name, user_memory, context, wait >>> 0);
        }
        default:
          return -22; // invalid argument
      }
    },

    run_on_main,
    module_drop,
    worker_id,
    end_worker: (worker, wait) => end_worker(worker >>> 0, wait >>> 0),
  };
}
