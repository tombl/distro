// SPDX-License-Identifier: MIT

import { listen_endpoint, post_endpoint } from "../internal/endpoint.ts";
import { KernelCopies, type UserCopies } from "./copy.ts";
import { after_instances, outlive_instance } from "./instances.ts";
import { copy_nonzero_pages } from "./nonzero-pages.ts";
import { getBuiltinModule, platform } from "./platform.ts";
import type { StartedMessage } from "./spawn.ts";
import { assert } from "../internal/assert.ts";
import { ENOMEM, module_errno, Space, type SpaceParts, type UserModule } from "./space.ts";
import {
  allocate_shared_memory,
  create_halt_error,
  HALT_KERNEL,
  type Imports,
  type Instance,
  uncatchable,
  kernel_imports,
  type MachineTerminationReason,
  memory_bytes,
  UserMemory,
  type UserWord,
  user_word_number,
} from "./wasm.ts";

/** A program whose memory is not allocated yet. */
interface ExecProgram {
  module: UserModule;
  minimum_pages: number;
  maximum_pages: number;
}

/*
 * Exec runs the new image in a successor worker, so that every worker hosts
 * one user memory for its whole life and ending the worker releases it. A
 * CLONE_VM child's worker hosts its parent's memory, so its first exec enters
 * the new memory in place instead (space_new). The two halves of a handoff
 * synchronize through the successor's control array:
 */
/** Whether the successor may enter the kernel: one of the HANDOFF_ values. */
const EXEC_HANDOFF = 0;
const HANDOFF_WAIT = 0;
const HANDOFF_RUN = 1;
const HANDOFF_ABORT = 2;

export interface ExecSuccessor extends ExecProgram {
  control: Int32Array<SharedArrayBuffer>;
}

export interface InitMessage {
  type: "init";
  fn: number;
  arg: number;
  vmlinux: WebAssembly.Module;
  memory: WebAssembly.Memory;
  user: SpaceParts | null;
  /** Set for a COPY clone. */
  copy: boolean;
  /**
   * The kernel's struct wasm_spawn_wait for a COPY clone or an exec
   * successor: this worker stores the result in it and raises its irq.
   */
  spawn_wait: number | null;
  /** Set when this worker succeeds an execing worker. */
  exec: ExecSuccessor | null;
}
export interface ForwardedInitMessage {
  type: "forwarded_init";
  port: MessagePort;
}
export type WorkerMessage =
  | {
      type: "spawn_worker";
      name: string;
      port: MessagePort;
    }
  | { type: "boot_console_write"; message: ArrayBuffer }
  | { type: "boot_console_close" }
  | { type: "terminate_machine"; reason: MachineTerminationReason }
  | { type: "run_on_main"; fn: number; arg: number }
  | { type: "trigger_irq"; irq: number }
  | { type: "worker_exit" };

/** Thrown by user.unwind() to abandon the user stack, caught by user.call(). */
const HALT_USER = create_halt_error("halt user");

const unavailable = () => {
  throw new Error("not available on worker thread");
};

const endpoint = platform.worker_endpoint();
const postMessage = (message: WorkerMessage, transfer?: Transferable[]) =>
  post_endpoint(endpoint, message, transfer);

/** Ends this worker. Kernel code must not run in it afterwards. */
function quit(): void {
  after_instances(() => {
    // Messages posted after platform.quit() are not guaranteed to arrive.
    postMessage({ type: "worker_exit" });
    platform.quit();
  });
}

function user_imports({
  kernel_memory,
  get_kernel_instance,
  copies,
  space,
}: {
  kernel_memory: WebAssembly.Memory;
  get_kernel_instance: () => Instance;
  /** The kernel instance's direct copies, which this task's copies hand over to. */
  copies: KernelCopies | null;
  /**
   * What this worker runs user code with, if any. Exec replaces the worker,
   * except in a CLONE_VM child, whose worker hosts its parent's memory until
   * it execs in place.
   */
  space: Space | null;
}): {
  space: Space | null;
  /** Moves the module compiled for exec into its successor. */
  take_compiled(handle: number): UserModule;
  /** Records the successor that exec_handoff() starts. */
  set_successor(control: Int32Array<SharedArrayBuffer>): void;
  imports: Imports["user"];
} {
  // Values of enum wasm_handler_result in asm/wasm_imports.h.
  const WASM_HANDLER_RETURNED = 0;
  const WASM_HANDLER_ESCAPED = 1;

  /** The bytes of a module that the kernel has yet to pass in full. */
  let compiling: Uint8Array<ArrayBuffer> | null = null;
  let compiled: UserModule | null = null;
  /** The space of an exec in place that may still fail. */
  let next: Space | null = null;
  let successor: Int32Array<SharedArrayBuffer> | null = null;
  // The exception a signal handler left through, such as a siglongjmp(). It
  // waits here while the kernel returns through the frames of the syscall
  // that delivered the signal, and user.rethrow resumes it beyond them.
  let escape: { error: unknown } | null = null;

  // Runs a handler, catching a wasm exception that would otherwise unwind the
  // kernel frames beneath it without running their epilogues. Only a thrown
  // WebAssembly.Exception, as siglongjmp() and C++ throw make, is an escape.
  // Traps, which may come from a nested syscall's kernel code, and the host's
  // own halts, which abandon those frames on purpose, pass through.
  function run_handler(handler: () => void): number {
    try {
      handler();
      return WASM_HANDLER_RETURNED;
    } catch (error) {
      if (!(error instanceof WebAssembly.Exception)) throw error;
      escape = { error };
      return WASM_HANDLER_ESCAPED;
    }
  }

  // Views of the whole kernel memory and of the user memory, kept between
  // copies, which are the hottest imports: every syscall that passes a buffer
  // or a struct makes one. Shared memories only grow, so a view that covers
  // a range when it is made covers it for good. A range past a view's end
  // reads memory.buffer again, which sees growth in other workers.
  let kernel_view: Uint8Array = new Uint8Array(0);
  let user_view_memory: WebAssembly.Memory | null = null;
  let user_view: Uint8Array = new Uint8Array(0);

  function kernel_bytes(end: number): Uint8Array {
    if (end > kernel_view.length) kernel_view = new Uint8Array(kernel_memory.buffer);
    return kernel_view;
  }

  function user_bytes(memory: WebAssembly.Memory, end: number): Uint8Array {
    if (memory !== user_view_memory || end > user_view.length) {
      user_view_memory = memory;
      user_view = new Uint8Array(memory.buffer);
    }
    return user_view;
  }

  // How many of the `length` bytes at `address` lie inside user memory. Like
  // a range that runs into an unmapped page, a range that runs off the end
  // of linear memory transfers up to the end: callers such as
  // generic_perform_write() rely on a short copy to make progress.
  function user_extent(user: Uint8Array, address: number, length: number): number {
    return address < user.length ? Math.min(length, user.length - address) : 0;
  }

  // Most copies are a few bytes, such as a syscall's struct, for which a
  // loop is faster than making the subarray that set() takes.
  const SMALL_COPY = 64;

  function copy_bytes(
    to: Uint8Array,
    destination: number,
    from: Uint8Array,
    source: number,
    length: number,
  ): void {
    if (length <= SMALL_COPY) {
      for (let i = 0; i < length; i++) to[destination + i] = from[source + i]!;
    } else {
      to.set(from.subarray(source, source + length), destination);
    }
  }

  // The aligned value of 1, 2 or 4 bytes at `uaddr`, for Atomics to access
  // whole. copy_bytes() copies a value in parts.
  function user_value(uaddr: number, size: number): Uint8Array | Uint16Array | Uint32Array | null {
    if (!space) return null;
    const View = size === 1 ? Uint8Array : size === 2 ? Uint16Array : Uint32Array;
    try {
      return new View(space.memory.buffer, uaddr >>> 0, 1);
    } catch {
      return null; // misaligned, or outside the memory
    }
  }

  function write_kernel_u32(addr: number, value: number): boolean {
    const bytes = memory_bytes(kernel_memory, addr >>> 0, Uint32Array.BYTES_PER_ELEMENT);
    if (!bytes) return false;

    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(0, value, true);
    return true;
  }

  // Each returns how many bytes it did not copy. A kernel range out of
  // bounds copies nothing. The direct copies in copy.ts give the same results.
  const js_copies: UserCopies = {
    read(to, from, n) {
      const length = n >>> 0;
      if (!space) return length;
      copies?.copied(space.memory);
      const destination = to >>> 0;
      const source = from >>> 0;
      const user = user_bytes(space.memory, source + length);
      const copied = user_extent(user, source, length);
      const kernel = kernel_bytes(destination + copied);
      if (destination + copied > kernel.length) return length;
      copy_bytes(kernel, destination, user, source, copied);
      return length - copied;
    },
    write(to, from, n) {
      const length = n >>> 0;
      if (!space) return length;
      copies?.copied(space.memory);
      const destination = to >>> 0;
      const source = from >>> 0;
      const user = user_bytes(space.memory, destination + length);
      const copied = user_extent(user, destination, length);
      const kernel = kernel_bytes(source + copied);
      if (source + copied > kernel.length) return length;
      copy_bytes(user, destination, kernel, source, copied);
      return length - copied;
    },
    write_zeroes(to, n) {
      const length = n >>> 0;
      if (!space) return length;
      copies?.copied(space.memory);
      const address = to >>> 0;
      const user = user_bytes(space.memory, address + length);
      const cleared = user_extent(user, address, length);
      if (cleared <= SMALL_COPY) {
        for (let i = address, end = address + cleared; i < end; i++) user[i] = 0;
      } else {
        user.fill(0, address, address + cleared);
      }
      return length - cleared;
    },
    put(to, value, size) {
      if (space) copies?.copied(space.memory);
      const user = user_value(to, size);
      if (!user) return -14; // bad address
      Atomics.store(user, 0, value);
      return 0;
    },
    get(value, from, size) {
      if (space) copies?.copied(space.memory);
      const user = user_value(from, size);
      if (!user) return -14; // bad address
      new Uint32Array(kernel_memory.buffer, value >>> 0, 1)[0] = Atomics.load(user, 0);
      return 0;
    },
  };

  function take_compiled(handle: number): UserModule {
    const module = compiled;
    compiled = null;
    assert(module?.handle === handle, "exec of a module that is not here");
    return module;
  }

  function release_successor(state: number) {
    if (!successor) return;
    Atomics.store(successor, EXEC_HANDOFF, state);
    Atomics.notify(successor, EXEC_HANDOFF);
    successor = null;
  }

  // For host work done on top of guest frames. Halts and guest exceptions
  // (C++ throws, longjmp out of a signal handler) keep going; anything else
  // becomes a trap, so the guest cannot catch it and run on.
  function guest_safe(error: unknown): unknown {
    if (error === HALT_USER || error === HALT_KERNEL) return error;
    if (error instanceof WebAssembly.Exception) return error;
    return uncatchable(error);
  }

  // Looks up a guest function pointer the kernel is about to call.
  function user_function(
    fn: UserWord,
    length?: number,
    message = "Invalid function signature",
  ): Function {
    assert(space);
    const f = space.table.get(user_word_number(fn));
    assert(typeof f === "function" && (length ?? f.length) === f.length, message);
    return f;
  }

  return {
    get space() {
      return space;
    },
    take_compiled,
    set_successor(control) {
      assert(!successor, "exec successor already spawned");
      successor = control;
    },
    imports: {
      // program management:
      compile(handle, bytes, offset, length, size) {
        compiled = null;
        try {
          if (offset === 0) compiling = new Uint8Array(size >>> 0);
          assert(compiling, "a module without its start");
          const source = bytes >>> 0;
          compiling.set(new Uint8Array(kernel_memory.buffer, source, length >>> 0), offset >>> 0);
          if ((offset >>> 0) + (length >>> 0) < compiling.length) return 0;
          compiled = { handle: handle >>> 0, module: new WebAssembly.Module(compiling) };
          compiling = null;
          return 0;
        } catch (error) {
          compiling = null;
          return module_errno(error);
        }
      },
      space_new(handle, minimum_pages, maximum_pages) {
        try {
          next = new Space({
            ...allocate_shared_memory(minimum_pages >>> 0, maximum_pages >>> 0),
            module: take_compiled(handle >>> 0),
          });
          return 0;
        } catch {
          return ENOMEM;
        }
      },
      space_enter() {
        assert(next, "no space to enter");
        // This drops the parent's memory, which its own worker keeps alive.
        // The direct copies hold it too.
        copies?.reset();
        space = next;
        next = null;
        // An escape from the replaced image has nowhere to go.
        escape = null;
      },
      space_drop() {
        compiling = null;
        compiled = null;
        next = null;
        release_successor(HANDOFF_ABORT);
      },
      instantiate(handle, table_size, offers, count) {
        assert(space?.module.handle === handle >>> 0, "a module that is not here");
        try {
          space.instantiate(
            table_size >>> 0,
            {
              memory: kernel_memory,
              functions: get_kernel_instance().exports.__indirect_function_table,
            },
            offers >>> 0,
            count >>> 0,
          );
          return 0;
        } catch (error) {
          return module_errno(error);
        }
      },
      exec_handoff() {
        assert(successor, "exec handoff without a successor");
        release_successor(HANDOFF_RUN);
        // The successor now runs on the task's kernel stack.
        quit();
        throw HALT_KERNEL;
      },
      unwind() {
        // The kernel calls this on its way out of an exec in place, with the
        // old image's frames still beneath it.
        throw HALT_USER;
      },
      call(slot, arg) {
        try {
          user_function(slot)(arg);
          console.warn("a thread's entry point returned without exiting");
        } catch (error) {
          if (error === HALT_USER) return 1;
          if (error === HALT_KERNEL) throw error;
          console.error("error running user module:", error);
        }
        return 0;
      },

      rethrow() {
        // The kernel's syscall function calls this after the syscall that ran
        // an escaping handler has returned through the kernel.
        assert(escape, "no signal handler escape to rethrow");
        const { error } = escape;
        escape = null;
        throw error;
      },

      // signal handling:
      // Signal handlers run on top of the interrupted guest's frames, so a
      // bad handler must not surface there as a catchable error.
      call_signal_handler(fn, sig) {
        try {
          const f = user_function(fn, 1);
          return run_handler(() => f(sig));
        } catch (error) {
          throw guest_safe(error);
        }
      },
      call_siginfo_handler(trampoline, fn, sig) {
        try {
          const f = user_function(trampoline, 2, "Invalid siginfo trampoline");
          return run_handler(() => f(fn, sig));
        } catch (error) {
          throw guest_safe(error);
        }
      },

      // memory:
      ...js_copies,
      futex_atomic_op(oldval, uaddr, op, oparg) {
        const word = user_value(uaddr, 4);
        if (!word) return -14; // bad address

        let old: number;
        switch (op) {
          case 0: // FUTEX_OP_SET
            old = Atomics.exchange(word, 0, oparg);
            break;
          case 1: // FUTEX_OP_ADD
            old = Atomics.add(word, 0, oparg);
            break;
          case 2: // FUTEX_OP_OR
            old = Atomics.or(word, 0, oparg);
            break;
          case 3: // FUTEX_OP_ANDN
            old = Atomics.and(word, 0, ~oparg);
            break;
          case 4: // FUTEX_OP_XOR
            old = Atomics.xor(word, 0, oparg);
            break;
          default:
            return -38; // function not implemented
        }

        return write_kernel_u32(oldval, old) ? 0 : -14; // bad address
      },
      futex_atomic_cmpxchg(oldval, uaddr, expected, replacement) {
        const word = user_value(uaddr, 4);
        if (!word) return -14; // bad address

        const old = Atomics.compareExchange(word, 0, expected, replacement);
        return write_kernel_u32(oldval, old) ? 0 : -14; // bad address
      },
    },
  };
}

/**
 * Makes the thread's space from the init message, copying the memory first for
 * a COPY clone or allocating it for an exec successor. Returns undefined if
 * that failed.
 */
function take_space(init: InitMessage): Space | null | undefined {
  // The event that delivered the message keeps it reachable for the worker's
  // lifetime, so clear the references there.
  const { user, copy, exec } = init;
  init.user = null;
  if (exec) {
    assert(!user && !copy, "exec successor with a user space");
    try {
      return new Space({
        ...allocate_shared_memory(exec.minimum_pages, exec.maximum_pages),
        module: exec.module,
      });
    } catch {
      return undefined;
    }
  }
  if (!user) {
    assert(!copy, "user memory copy without a user space");
    return null;
  }
  user.memory.grow(0);
  if (!copy) return new Space(user);

  // fork.c permits COPY only for a single-user mm, and the parent sleeps in
  // the kernel until this worker reports, so the source is stable. Allocate
  // here so the private backing store is owned by the destination isolate,
  // not the long-lived parent.
  try {
    const source = memory_bytes(user.memory, 0);
    if (!source) throw new RangeError("invalid source memory");
    const copied = allocate_shared_memory(source.byteLength / 0x10000, user.maximum_pages);
    const destination = memory_bytes(copied.memory, 0, source.byteLength);
    if (!destination) throw new RangeError("invalid destination memory");
    // The fresh memory reads as zero, and a process's memory is mostly zero
    // (a shell's 17 MiB holds about 54 non-zero 4 KiB pages), so copy only
    // the non-zero pages: the others never become resident in the child.
    copy_nonzero_pages(user.memory, destination, source.byteLength);
    return new Space({ ...copied, module: user.module });
  } catch {
    return undefined;
  }
}

/**
 * Reports a COPY clone's or exec successor's result to the kernel, which is
 * sleeping on the spawn wait: store it, then raise the wait's irq.
 */
function report_spawn(
  memory: WebAssembly.Memory,
  wait: number,
  status: number,
  instance?: Instance,
) {
  const words = new Int32Array(memory.buffer, wait >>> 0, 2);
  const irq = words[1]!;
  Atomics.store(words, 0, status);
  if (instance) instance.exports.trigger_irq(irq);
  // Without a kernel instance, the page raises it.
  else postMessage({ type: "trigger_irq", irq });
}

function start(init: InitMessage) {
  const { fn, arg, vmlinux, memory, exec, spawn_wait } = init;
  // Refresh every WebAssembly.Memory received across a worker boundary
  // immediately, including any future additions to InitMessage. Chromium can
  // retain the fixed-length buffer wrapper captured before another isolate
  // grows it; grow(0) refreshes the wrapper before constructing any views.
  memory.grow(0);

  // A failed copy or allocation fails the clone or execve with ENOMEM, before
  // execve's point of no return.
  const space = take_space(init);
  const copies = KernelCopies.create(memory);
  const user = user_imports({
    kernel_memory: memory,
    get_kernel_instance: () => instance,
    copies,
    space: space ?? null,
  });
  copies?.bind(user.imports);
  let instance: Instance;
  try {
    instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user, copies)) as Instance;
    outlive_instance(instance, memory);
  } catch (error) {
    if (spawn_wait === null) throw error;
    report_spawn(memory, spawn_wait, ENOMEM);
    quit();
    return;
  }
  if (space === undefined) {
    assert(spawn_wait !== null, "a user space without a spawn wait");
    report_spawn(memory, spawn_wait, ENOMEM, instance);
    quit();
    return;
  }
  if (spawn_wait !== null) report_spawn(memory, spawn_wait, 1, instance);

  if (exec) {
    // The execing worker still runs on the task's kernel stack. Wait in JS,
    // so this worker runs no kernel code until that worker has left.
    let handoff: number;
    while ((handoff = Atomics.load(exec.control, EXEC_HANDOFF)) === HANDOFF_WAIT) {
      Atomics.wait(exec.control, EXEC_HANDOFF, HANDOFF_WAIT);
    }
    if (handoff !== HANDOFF_RUN) {
      quit();
      return;
    }
  }

  try {
    instance.exports.__indirect_function_table.get(fn >>> 0)!(arg);
  } catch (error) {
    if (error === HALT_KERNEL) return;
    throw error;
  }
}

function worker_imports(
  { vmlinux, memory }: InitMessage,
  user: ReturnType<typeof user_imports>,
  copies: KernelCopies | null,
) {
  return {
    env: { memory },
    boot: {
      get_devicetree: unavailable,
      get_initramfs: unavailable,
      get_initrd: unavailable,
    },
    user: { ...user.imports, ...copies?.imports },
    kernel: kernel_imports({
      is_worker: true,
      memory,
      spawn_worker(fn, arg, name, user_memory, space, spawn_wait) {
        let exec: ExecSuccessor | null = null;
        if (user_memory === UserMemory.Exec) {
          assert(spawn_wait !== null, "an exec successor without a spawn wait");
          const wait = new Uint32Array(memory.buffer, spawn_wait, 5);
          exec = {
            module: user.take_compiled(wait[2]!),
            minimum_pages: wait[3]!,
            maximum_pages: wait[4]!,
            control: new Int32Array(new SharedArrayBuffer(4)),
          };
        }

        const direct = new MessageChannel();
        postMessage(
          {
            type: "spawn_worker",
            name,
            port: direct.port1,
          },
          [direct.port1],
        );
        direct.port2.postMessage({
          type: "init",
          fn,
          arg,
          vmlinux,
          memory,
          user: space && {
            memory: space.memory,
            maximum_pages: space.maximum_pages,
            module: space.module,
          },
          copy: user_memory === UserMemory.Copy,
          spawn_wait,
          exec,
        } satisfies InitMessage);

        // Never wait here: the new worker may not start until another worker
        // exits. For COPY and EXEC the kernel sleeps on spawn_wait, which the
        // new worker completes; an exec that fails later aborts the successor.
        if (exec) user.set_successor(exec.control);
        return 0;
      },
      boot_console_write(message) {
        postMessage({ type: "boot_console_write", message });
      },
      boot_console_close() {
        postMessage({ type: "boot_console_close" });
      },
      terminate_machine(reason) {
        postMessage({ type: "terminate_machine", reason });
      },
      run_on_main(fn, arg) {
        postMessage({ type: "run_on_main", fn, arg });
      },
      get_space() {
        return user.space;
      },
      quit,
    }),
    virtio: {
      set_features: unavailable,
      setup: unavailable,
      reset: unavailable,
      enable_vring: unavailable,
      disable_vring: unavailable,
      notify: unavailable,
    },
  } satisfies Imports;
}

listen_endpoint(endpoint, {
  message(raw) {
    const message = raw as InitMessage | ForwardedInitMessage;

    // Initial workers receive InitMessage directly from the page. Workers
    // spawned by another worker receive their InitMessage over this port, which
    // works around a WebKit bug reclaiming shared Wasm memory across JS VMs.
    if (message.type === "forwarded_init") {
      const { port } = message;
      const stop_listening = listen_endpoint(port, {
        message(data) {
          stop_listening();
          port.close();
          start(data as InitMessage);
        },
      });
      port.start();
      return;
    }

    start(message);
  },
});

// The page holds its messages to a web worker until this one: see spawn.ts.
if (!getBuiltinModule) post_endpoint(endpoint, { type: "started" } satisfies StartedMessage);
