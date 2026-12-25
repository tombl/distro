// SPDX-License-Identifier: MIT

import { platform } from "../platform.ts";
import { assert } from "../assert.ts";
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
  OfferKind,
  type Modules,
  pick_modules,
  type UserContext,
  UserMemory,
  type UserWord,
  user_word_number,
} from "./wasm.ts";
import { exit_after_instances, keep_memory } from "./webkit-memories.ts";

/** A program whose memory is not allocated yet. */
interface ExecProgram {
  /** What the execing worker holds of its modules; the page adds the rest. */
  modules: Modules;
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
  user: UserContext | null;
  /** Set for a COPY clone. */
  copy: boolean;
  /**
   * The kernel's struct wasm_worker_wait for a COPY clone or an exec
   * successor: this worker stores the result in it and raises its irq.
   */
  spawn_wait: number | null;
  /** Set when this worker succeeds an execing worker. */
  exec: ExecSuccessor | null;
}
/** What the page sends a worker first, and only it: the worker's name and work. */
export interface StartMessage {
  worker: number;
  /** For `platform.hold`. */
  lock: string;
  init: InitMessage | ForwardedInitMessage;
}
export interface ForwardedInitMessage {
  type: "forwarded_init";
  port: MessagePort;
  /** Those that the spawning worker asked the page for. */
  modules: Modules;
}
export type WorkerMessage =
  | {
      type: "spawn_worker";
      name: string;
      port: MessagePort;
      /** The modules that the new worker needs from the page, or all it holds. */
      modules: readonly number[] | "all";
    }
  /** A module for the page to hold, and its struct wasm_publish. */
  | { type: "module_put"; handle: number; module: WebAssembly.Module; publish: number }
  | { type: "module_drop"; handle: number }
  | { type: "boot_console_write"; message: ArrayBuffer }
  | { type: "boot_console_close" }
  | { type: "terminate_machine"; reason: MachineTerminationReason }
  | { type: "run_on_main"; fn: number; arg: number }
  /** Ends another worker, for a kill, and completes a struct wasm_worker_wait. */
  | { type: "end_worker"; worker: number; wait: number }
  | { type: "trigger_irq"; irq: number }
  | { type: "worker_exit" };

/** Kernel error codes, the last two for what an engine throws. */
const ENOENT = -2;
const ENOEXEC = -8;
const ENOMEM = -12;

/** ENOEXEC for what is wrong with a module, and ENOMEM for all else. */
function module_errno(error: unknown): number {
  return error instanceof WebAssembly.CompileError ||
    error instanceof WebAssembly.LinkError ||
    error instanceof WebAssembly.RuntimeError
    ? ENOEXEC
    : ENOMEM;
}

/**
 * Makes a module or an instance, and tries again if there is no room for its
 * code. Firefox frees the code of dead modules only once that has happened.
 */
function make_room<T>(make: () => T): T {
  try {
    return make();
  } catch (error) {
    if (module_errno(error) !== ENOMEM) throw error;
    return make();
  }
}

/** Thrown by user.unwind() to abandon the user stack, caught by user.call(). */
const HALT_USER = create_halt_error("halt user");

const unavailable = () => {
  throw new Error("not available on worker thread");
};

const parent = platform.parent!;
const post = (message: WorkerMessage, transfer?: Transferable[]) =>
  parent.postMessage(message, transfer);

/** Ends this worker. Kernel code must not run in it afterwards. */
function quit(): void {
  exit_after_instances(() => {
    post({ type: "worker_exit" });
    platform.exit();
  });
}

/** What the instances in a worker's space share, besides its memory. */
interface Linkage {
  table: WebAssembly.Table;
  /** By the kernel's numbers for them, as the tags are. */
  globals: WebAssembly.Global[];
  tags: WebAssembly.Tag[];
}

/** sizeof(struct wasm_offer) in asm/wasm_imports.h. */
const WASM_OFFER_SIZE = 16;

/** Reads the imports that the kernel offers a module, a list of struct wasm_offer. */
function read_offers(
  kernel_memory: WebAssembly.Memory,
  offers: number,
  count: number,
  {
    functions,
    memory,
    linkage: { table, globals, tags },
  }: { functions: WebAssembly.Table; memory: WebAssembly.Memory; linkage: Linkage },
): WebAssembly.Imports {
  const bytes = new Uint8Array(kernel_memory.buffer);
  const read_name = (address: number) =>
    String.fromCharCode(...bytes.subarray(address, bytes.indexOf(0, address)));
  function offered(kind: number, value: number): WebAssembly.ImportValue {
    switch (kind) {
      case OfferKind.Function:
        // Linked directly, so calls into the kernel never pass through JS.
        return functions.get(value)!;
      case OfferKind.Memory:
        return memory;
      case OfferKind.Table:
        return table;
      case OfferKind.Number:
        return value;
      case OfferKind.Global:
        return (globals[value] ??= new WebAssembly.Global({ value: "i32", mutable: true }, 0));
      case OfferKind.Tag:
        // TypeScript's types do not have a tag as an import.
        return (tags[value] ??= new WebAssembly.Tag({
          parameters: ["i32"],
        })) as unknown as WebAssembly.ImportValue;
      default:
        throw new Error(`unknown kind of import: ${kind}`);
    }
  }
  const imports: WebAssembly.Imports = {};
  for (let i = 0; i < count; i++) {
    const [module, name, kind, value] = new Uint32Array(
      kernel_memory.buffer,
      offers + i * WASM_OFFER_SIZE,
      WASM_OFFER_SIZE / Uint32Array.BYTES_PER_ELEMENT,
    );
    (imports[read_name(module!)] ??= {})[read_name(name!)] = offered(kind!, value!);
  }
  return imports;
}

function user_imports({
  kernel_memory,
  get_kernel_instance,
  context,
  page_modules,
}: {
  kernel_memory: WebAssembly.Memory;
  get_kernel_instance: () => Instance;
  /**
   * The user image this worker hosts, if any. Exec replaces the worker,
   * except in a CLONE_VM child, whose worker hosts its parent's memory until
   * it execs in place.
   */
  context: UserContext | null;
  /** Modules that the page held when this worker started. */
  page_modules: Modules;
}): {
  context: UserContext | null;
  /** The module, if this worker holds it. */
  find_module(handle: number): WebAssembly.Module | undefined;
  /** Records the successor that exec_handoff() starts. */
  set_successor(control: Int32Array<SharedArrayBuffer>): void;
  imports: Imports["user"];
} {
  // Values of enum wasm_handler_result in asm/wasm_imports.h.
  const WASM_HANDLER_RETURNED = 0;
  const WASM_HANDLER_ESCAPED = 1;

  const new_linkage = (): Linkage => ({
    table: new WebAssembly.Table({ initial: 0, element: "anyfunc" }),
    globals: [],
    tags: [],
  });
  let linkage = new_linkage();
  /** The bytes of a module that the kernel has yet to pass in full. */
  let compiling: Uint8Array<ArrayBuffer> | null = null;
  let compiled: { handle: number; module: WebAssembly.Module } | null = null;
  /** The space of an exec in place that may still fail. */
  let next: UserContext | null = null;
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

  function copy_bytes(
    destination_memory: WebAssembly.Memory,
    destination: number,
    source_memory: WebAssembly.Memory,
    source: number,
    length: number,
  ): number {
    const to = memory_bytes(destination_memory, destination, length);
    const from = memory_bytes(source_memory, source, length);
    if (!to || !from) return length;

    try {
      to.set(from);
      return 0;
    } catch {
      return length;
    }
  }

  // How many of the `length` bytes at `address` lie inside user memory. Like
  // a range that runs into an unmapped page, a range that runs off the end
  // of linear memory transfers up to the end: callers such as
  // generic_perform_write() rely on a short copy to make progress.
  function user_extent(address: number, length: number): number {
    assert(context);
    const size = context.memory.buffer.byteLength;
    return address < size ? Math.min(length, size - address) : 0;
  }

  // The aligned value of 1, 2 or 4 bytes at `uaddr`, for Atomics to access
  // whole. TypedArray.set() may copy a value in parts.
  function user_value(uaddr: number, size: number): Uint8Array | Uint16Array | Uint32Array | null {
    if (!context) return null;
    const View = size === 1 ? Uint8Array : size === 2 ? Uint16Array : Uint32Array;
    try {
      return new View(context.memory.buffer, uaddr >>> 0, 1);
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

  function find_module(handle: number): WebAssembly.Module | undefined {
    if (compiled?.handle === handle) return compiled.module;
    return context?.modules.get(handle) ?? page_modules.get(handle);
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
  function user_function(fn: UserWord): Function {
    const f = linkage.table.get(user_word_number(fn));
    assert(typeof f === "function", "Invalid function pointer");
    return f;
  }

  return {
    get context() {
      return context;
    },
    find_module,
    set_successor(control) {
      assert(!successor, "exec successor already spawned");
      successor = control;
    },
    imports: {
      // program management:
      compile(handle, bytes, offset, length, size, publish) {
        try {
          if (offset === 0) compiling = new Uint8Array(size >>> 0);
          const source = new Uint8Array(kernel_memory.buffer, bytes >>> 0, length >>> 0);
          compiling!.set(source, offset >>> 0);
          if ((offset >>> 0) + source.length < compiling!.length) return 0;
          const module = make_room(() => new WebAssembly.Module(compiling!));
          compiled = { handle: handle >>> 0, module };
          compiling = null;
          if (publish) {
            post({ type: "module_put", handle: handle >>> 0, module, publish: publish >>> 0 });
          }
          return 0;
        } catch (error) {
          return module_errno(error);
        }
      },
      module_held(handle) {
        return find_module(handle >>> 0) ? 1 : 0;
      },
      space_new(handles, count, minimum_pages, maximum_pages) {
        const wanted = new Uint32Array(kernel_memory.buffer, handles >>> 0, count >>> 0);
        try {
          next = {
            modules: pick_modules(wanted, find_module),
            ...allocate_shared_memory(minimum_pages >>> 0, maximum_pages >>> 0),
          };
          return 0;
        } catch {
          return ENOMEM;
        }
      },
      space_enter() {
        // This drops the parent's memory, which its own worker keeps alive.
        context = next;
        next = null;
        compiled = null;
        page_modules.clear();
        linkage = new_linkage();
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
        const module = find_module(handle >>> 0);
        if (!module) return ENOENT;
        try {
          const { table } = linkage;
          table.grow(Math.max(0, (table_size >>> 0) - table.length));
          const imports = read_offers(kernel_memory, offers >>> 0, count >>> 0, {
            functions: get_kernel_instance().exports.__indirect_function_table,
            memory: context!.memory,
            linkage,
          });
          const instance = make_room(() => new WebAssembly.Instance(module, imports));
          keep_memory(context!.memory, instance);
          context!.modules.set(handle >>> 0, module);
          return 0;
        } catch (error) {
          return module_errno(error);
        }
      },
      clear(slot, slots) {
        const { table } = linkage;
        const end = Math.min((slot >>> 0) + (slots >>> 0), table.length);
        for (let i = slot >>> 0; i < end; i++) table.set(i, null);
      },
      module_drop(handle) {
        context!.modules.delete(handle >>> 0);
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
          linkage.table.get(user_word_number(slot))(arg);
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
          // C lets a program install `void handler()`, which ignores the
          // argument. A call from JavaScript allows that too.
          const f = user_function(fn);
          return run_handler(() => f(sig));
        } catch (error) {
          throw guest_safe(error);
        }
      },
      call_siginfo_handler(trampoline, fn, sig) {
        try {
          const f = user_function(trampoline);
          return run_handler(() => f(fn, sig));
        } catch (error) {
          throw guest_safe(error);
        }
      },

      // memory:
      read(to, from, n) {
        const length = n >>> 0;
        if (!context) return length;
        const source = from >>> 0;
        const copied = user_extent(source, length);
        return (
          length - copied + copy_bytes(kernel_memory, to >>> 0, context.memory, source, copied)
        );
      },
      write(to, from, n) {
        const length = n >>> 0;
        if (!context) return length;
        const destination = to >>> 0;
        const copied = user_extent(destination, length);
        return (
          length -
          copied +
          copy_bytes(context.memory, destination, kernel_memory, from >>> 0, copied)
        );
      },
      write_zeroes(to, n) {
        const length = n >>> 0;
        if (!context) return length;
        const address = to >>> 0;
        const cleared = user_extent(address, length);
        const destination = memory_bytes(context.memory, address, cleared);
        if (!destination) return length;

        try {
          destination.fill(0);
          return length - cleared;
        } catch {
          return length;
        }
      },
      // Growing by nothing returns the size, even after another thread grew it.
      memory_size: () => context?.memory.grow(0) ?? 0,
      put(to, value, size) {
        const user = user_value(to, size);
        if (!user) return -14; // bad address
        Atomics.store(user, 0, value);
        return 0;
      },
      get(value, from, size) {
        const user = user_value(from, size);
        if (!user) return -14; // bad address
        new Uint32Array(kernel_memory.buffer, value >>> 0, 1)[0] = Atomics.load(user, 0);
        return 0;
      },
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
 * Moves the user context out of the init message, copying it first for a
 * COPY clone or allocating it for an exec successor. Returns undefined if
 * that failed. Exec always needs a new memory, here and in space_new(): programs
 * are linked to assume that theirs reads as zero.
 */
function take_user_context(
  init: InitMessage,
  page_modules: Modules,
): UserContext | null | undefined {
  // The event that delivered the message keeps it reachable for the worker's
  // lifetime, so clear the references there.
  const { user, copy, exec } = init;
  init.user = null;
  if (exec) {
    // The space has them from here on, and can let go of them.
    const modules = new Map([...exec.modules, ...page_modules]);
    page_modules.clear();
    try {
      return {
        modules,
        ...allocate_shared_memory(exec.minimum_pages, exec.maximum_pages),
      };
    } catch {
      return undefined;
    }
  }
  if (!user) return null;
  user.memory.grow(0);
  if (!copy) return user;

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
    destination.set(source);
    return { modules: user.modules, ...copied };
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
  else post({ type: "trigger_irq", irq });
}

function start(worker: number, init: InitMessage, page_modules: Modules = new Map()) {
  const { fn, arg, vmlinux, memory, exec, spawn_wait } = init;
  // Refresh every WebAssembly.Memory received across a worker boundary
  // immediately, including any future additions to InitMessage. Chromium can
  // retain the fixed-length buffer wrapper captured before another isolate
  // grows it; grow(0) refreshes the wrapper before constructing any views.
  memory.grow(0);

  // A failed copy or allocation fails the clone or execve with ENOMEM, before
  // execve's point of no return.
  const context = take_user_context(init, page_modules);
  const user = user_imports({
    kernel_memory: memory,
    get_kernel_instance: () => instance,
    context: context ?? null,
    page_modules,
  });
  let instance: Instance;
  try {
    instance = new WebAssembly.Instance(vmlinux, worker_imports(worker, init, user)) as Instance;
    keep_memory(memory, instance);
  } catch (error) {
    if (spawn_wait === null) throw error;
    report_spawn(memory, spawn_wait, ENOMEM);
    quit();
    return;
  }
  if (spawn_wait !== null) {
    report_spawn(memory, spawn_wait, context === undefined ? ENOMEM : 1, instance);
    if (context === undefined) {
      quit();
      return;
    }
  }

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
  worker: number,
  { vmlinux, memory }: InitMessage,
  user: ReturnType<typeof user_imports>,
) {
  return {
    env: { memory },
    boot: {
      get_devicetree: unavailable,
      get_initramfs: unavailable,
      get_initrd: unavailable,
    },
    user: user.imports,
    kernel: kernel_imports({
      memory,
      spawn_worker(fn, arg, name, user_memory, context, spawn_wait) {
        let exec: ExecSuccessor | null = null;
        let missing: number[] = [];
        if (user_memory === UserMemory.Exec) {
          // From the kernel's struct wasm_worker_wait.
          const [, , list, count, minimum_pages, maximum_pages] = new Uint32Array(
            memory.buffer,
            spawn_wait!,
            6,
          );
          const handles = new Uint32Array(memory.buffer, list, count);
          const modules = pick_modules(handles, user.find_module);
          missing = [...handles].filter((handle) => !modules.has(handle));
          exec = {
            modules,
            minimum_pages: minimum_pages!,
            maximum_pages: maximum_pages!,
            control: new Int32Array(new SharedArrayBuffer(4)),
          };
        }

        const direct = new MessageChannel();
        post(
          {
            type: "spawn_worker",
            name,
            port: direct.port1,
            modules: user_memory === UserMemory.Borrow ? "all" : missing,
          },
          [direct.port1],
        );
        direct.port2.postMessage({
          type: "init",
          fn,
          arg,
          vmlinux,
          memory,
          user: context,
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
        post({ type: "boot_console_write", message });
      },
      boot_console_close() {
        post({ type: "boot_console_close" });
      },
      terminate_machine(reason) {
        post({ type: "terminate_machine", reason });
      },
      run_on_main(fn, arg) {
        post({ type: "run_on_main", fn, arg });
      },
      module_drop(handle) {
        post({ type: "module_drop", handle: handle >>> 0 });
      },
      worker_id: () => worker,
      end_worker(worker, wait) {
        post({ type: "end_worker", worker, wait });
      },
      get_user_context() {
        return user.context;
      },
      worker_exit: quit,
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

platform.listen(parent, {
  message(raw) {
    const { worker, lock, init } = raw as StartMessage;
    platform.hold(lock, () => {
      // Initial workers receive InitMessage directly from the page. Workers
      // spawned by another worker receive their InitMessage over this port, which
      // works around a WebKit bug reclaiming shared Wasm memory across JS VMs.
      if (init.type === "forwarded_init") {
        const { port, modules } = init;
        const stop_listening = platform.listen(port, {
          message(data) {
            stop_listening();
            port.close();
            start(worker, data as InitMessage, modules);
          },
        });
        port.start();
        return;
      }

      start(worker, init);
    });
  },
});
