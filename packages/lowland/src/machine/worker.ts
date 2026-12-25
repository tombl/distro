// SPDX-License-Identifier: MIT

import { KernelCopies, type UserCopies } from "./copy.ts";
import { listen_endpoint, post_endpoint } from "../internal/endpoint.ts";
import {
  EXEC_IMAGE_HANDLE,
  EXEC_IMAGE_MAXIMUM_PAGES,
  EXEC_IMAGE_MINIMUM_PAGES,
  EXEC_IMAGE_WORDS,
} from "./exec-cache.ts";
import { after_instances, allocate, outlive_instance } from "./instances.ts";
import { copy_nonzero_pages } from "./nonzero-pages.ts";
import { getBuiltinModule, platform } from "./platform.ts";
import { zero_memory } from "./scrub.ts";
import type { StartedMessage } from "./spawn.ts";
import { stack_imports } from "./stacks.ts";
import { assert } from "../internal/assert.ts";
import { read_wasm_memories } from "./wasm_binary.ts";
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
  user_module_imports_supported,
  type UserContext,
  UserMemory,
  type UserWord,
  user_word_number,
} from "./wasm.ts";

/** A compiled user image whose memory is not allocated yet. */
interface ExecImage {
  /**
   * Null for an exec cache hit until it runs in place in this worker, which
   * takes the Module from exec_modules, or the page sends its successor it.
   */
  module: WebAssembly.Module | null;
  /** The page's handle for the image of a hit, which the kernel holds. */
  cached: number | null;
  minimum_pages: number;
  maximum_pages: number;
}

/*
 * Exec runs the new image in a successor worker, so that every thread hosts
 * one user memory for its whole life, which dies with the thread. A
 * CLONE_VM child's worker hosts its parent's memory, so its first exec swaps
 * in the new memory in place instead (exec_prepare). A COPY clone's first
 * exec runs in place too, reusing the clone's memory for the new image: see
 * exec_in_place() in the kernel's binfmt_wasm.c for why it must not drop it.
 * The two halves of a handoff synchronize through the successor's control
 * array:
 */
/** Whether the successor may enter the kernel: one of the HANDOFF_ values. */
const EXEC_HANDOFF = 0;
const HANDOFF_WAIT = 0;
const HANDOFF_RUN = 1;
const HANDOFF_ABORT = 2;

export interface ExecSuccessor extends ExecImage {
  control: Int32Array<SharedArrayBuffer>;
}

/** The kernel, which every thread of a machine runs. */
export interface Machine {
  vmlinux: WebAssembly.Module;
  memory: WebAssembly.Memory;
}
/**
 * A thread's user context as its InitMessage carries it. Receiving a shared
 * WebAssembly.Memory costs its engine up to a millisecond, which a worker
 * spends only on a memory it does not hold already: the spawning worker
 * posts the memory in a UserMemoryMessage after the InitMessage, and a
 * worker that holds it closes the port before that message arrives.
 */
export interface ThreadUser {
  module: WebAssembly.Module;
  maximum_pages: number;
  /** Names the memory among those of the machine's workers. */
  memory_id: string;
}
export interface UserMemoryMessage {
  memory: WebAssembly.Memory;
}
export interface InitMessage {
  type: "init";
  fn: number;
  arg: number;
  /** The kernel, unless the page sent this worker it already. */
  machine?: Machine;
  user: ThreadUser | null;
  /** Set for a COPY clone. */
  copy: boolean;
  /**
   * The kernel's struct wasm_spawn_wait for a COPY clone or an exec
   * successor: this worker stores the result in it and raises its irq.
   */
  spawn_wait: number | null;
  /** Set when this worker succeeds an execing worker. */
  exec: ExecSuccessor | null;
  /** Set for a COPY clone: where it may wait for its parent's next. */
  next_fork: NextFork | null;
}
/**
 * Sent to a pooled worker as soon as it starts, so that it makes its kernel
 * instance while it waits for a thread rather than after it gets one.
 */
export interface PrewarmMessage {
  type: "prewarm";
  vmlinux: WebAssembly.Module;
  memory: WebAssembly.Memory;
  /** The exec cache's images, by handle. */
  exec_modules: [number, WebAssembly.Module][];
}
export interface ForwardedInitMessage {
  type: "forwarded_init";
  port: MessagePort;
  /** The kernel, unless the page sent this worker it already. */
  machine?: Machine;
  /** The cached image of an exec successor, which its InitMessage lacks. */
  exec_module?: WebAssembly.Module;
  /** The exec cache's images that the page has not sent this worker yet. */
  exec_modules: [number, WebAssembly.Module][];
  /** The handle of every image in the exec cache, which the worker keeps. */
  exec_handles: number[];
  /** Whether the thread can use them: see spawn_worker. */
  exec_in_place: boolean;
}
export type WorkerMessage =
  /** Starts a worker with no user memory. */
  | { type: "spawn_kernel_worker"; name: string; fn: number; arg: number }
  | {
      type: "spawn_worker";
      name: string;
      port: MessagePort;
      /**
       * Whether the thread shares or copies a user context, whose first exec
       * may run in place and so use the exec cache's images.
       */
      exec_in_place: boolean;
      /** For an exec successor of a cache hit: the image to send it. */
      exec_cached?: number;
    }
  /** A compiled image for the exec cache, and its struct wasm_exec_image. */
  | { type: "exec_cache_put"; handle: number; module: WebAssembly.Module; image: number }
  | { type: "exec_cache_drop"; handle: number }
  | { type: "boot_console_write"; message: ArrayBuffer }
  | { type: "boot_console_close" }
  | { type: "terminate_machine"; reason: MachineTerminationReason }
  | { type: "run_on_main"; fn: number; arg: number }
  | { type: "trigger_irq"; irq: number }
  /**
   * The worker's thread ended, and it offers itself and its kernel instance
   * for another. It still holds the user memories the engine has not
   * collected, including its last thread's, and the exec cache's images
   * under exec_handles.
   */
  | ({ type: "worker_idle"; exec_handles: number[] } & Held)
  /** An idle worker collected some of the user memories it held. */
  | ({ type: "worker_held" } & Held)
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
  prewarmed = null;
  received = null;
  drop_spare();
  stop_collecting();
  after_instances(() => {
    // Messages posted after platform.quit() are not guaranteed to arrive.
    postMessage({ type: "worker_exit" });
    platform.quit();
  });
}

/** The page's answer to worker_idle when it does not want the worker. */
export interface QuitMessage {
  type: "quit";
}

/**
 * The page's answer to worker_idle when it wants the worker, but not the
 * memories: the worker offers itself again once it holds none, or quits.
 */
export interface ReleaseMessage {
  type: "release";
}

/** The page's answer to worker_idle when it wants the worker, not its spare. */
export interface DropSpareMessage {
  type: "drop_spare";
}

/*
 * A worker whose thread ends offers itself to the page for another thread,
 * keeping its kernel instance, rather than ending: starting a worker and
 * instantiating the kernel cost more than the rest of a spawn. The thread
 * ends when its task dies or an exec hands the task to a successor, inside
 * the kernel, which then halts the worker by throwing HALT_KERNEL through
 * its frames; start() catches it.
 */
let thread_ended = false;

/*
 * Only a garbage collection frees a user memory. A memory costs its engine
 * little heap, so collections are rare in a worker that runs kernel code,
 * and a reused worker would keep the dead memories of many past threads, with
 * their pages and their reservations of address space, for as long as its
 * next thread lives. The page bounds what its workers hold: past that, it asks
 * each worker that goes idle to collect. A worker tracks each user memory it
 * has referenced, its threads' own and those borrowed from a parent, until the
 * engine collects it, and reports what it holds as it goes idle and as it
 * collects.
 */
const held = new Set<WeakRef<WebAssembly.Memory>>();
const tracked = new WeakSet<WebAssembly.Memory>();
let report_collections = false;
let report_queued = false;
const collection = new FinalizationRegistry<WeakRef<WebAssembly.Memory>>((ref) => {
  held.delete(ref);
  on_collected?.();
  // Only an idle worker runs this callback, as a busy one is in the kernel.
  // One report covers all a collection freed.
  if (!report_collections || report_queued) return;
  report_queued = true;
  queueMicrotask(() => {
    report_queued = false;
    if (report_collections) postMessage({ type: "worker_held", ...holding() });
  });
});

function track(memory: WebAssembly.Memory): void {
  if (tracked.has(memory)) return;
  tracked.add(memory);
  const ref = new WeakRef(memory);
  held.add(ref);
  collection.register(memory, ref);
}

/*
 * A thread's user memory dies with it, unless the thread shared it with a
 * CLONE_VM thread, which may outlive it. The worker keeps the last dead one,
 * zeroed, for its next image or COPY clone. A new memory costs more than
 * zeroing the pages the old image wrote: each page faults in on first touch,
 * and the engine charges each memory to its heap, collecting for it. The
 * worker zeroes the memory as its thread ends, before it offers itself for
 * another, so the next spawn does not wait for it.
 *
 * The spare counts among the memories the worker holds, and an idle worker
 * frees it after SPARE_IDLE_MS, or when the page asks. A CLONE_VM child keeps it
 * for an exec in place; one that is a thread of its parent never execs in
 * place, so it keeps the spare for its whole life.
 */

/** The memories this worker allocated, which only its own threads write. */
const allocated = new WeakSet<WebAssembly.Memory>();
/** The memories this worker shared with a CLONE_VM thread. */
const shared = new WeakSet<WebAssembly.Memory>();
let spare: { memory: WebAssembly.Memory; maximum_pages: number } | null = null;
let spare_timeout: ReturnType<typeof setTimeout> | undefined;
/** Zeroing a memory reads all of it: past this size, a new one costs less. */
const SPARE_MAXIMUM_BYTES = 32 * 2 ** 20;
/** A burst of spawns reuses its spares within milliseconds. */
const SPARE_IDLE_MS = 1000;

/** Keeps a thread's memory for the next, if it died with the thread. */
function keep_spare(context: UserContext | null): void {
  if (!context) return;
  const { memory, maximum_pages } = context;
  if (!allocated.has(memory) || shared.has(memory)) return;
  if (memory.buffer.byteLength > SPARE_MAXIMUM_BYTES) return;
  try {
    // Like a new memory, the next image's must read as zero, including the
    // once-flag of the start function that initializes its data.
    zero_memory(memory);
  } catch {
    return;
  }
  spare = { memory, maximum_pages };
}

function drop_spare(): void {
  clearTimeout(spare_timeout);
  spare = null;
}

/** Frees an idle worker's spare. */
function release_spare(): void {
  drop_spare();
  // A worker the page asked to collect waits for this memory too.
  if (!on_collected) collect(() => {});
}

/**
 * allocate_shared_memory() for a user memory, tracked until it is collected,
 * or the spare, if it is no larger than initial_pages. Memories cannot
 * shrink, and a new image starts at its module's minimum, as a new memory
 * would: its allocator and brk() learn the size from memory.size, and a
 * COPY clone goes on from its parent's state, which knows the parent's size.
 */
function allocate_user_memory(initial_pages: number, maximum_pages: number) {
  const reused = spare;
  spare = null;
  const pages = reused ? reused.memory.buffer.byteLength / 0x10000 : 0;
  // The reservation must be what this image, with its RLIMIT_AS, allows.
  if (reused?.maximum_pages === maximum_pages && pages <= initial_pages) {
    try {
      if (pages < initial_pages) reused.memory.grow(initial_pages - pages);
      return reused;
    } catch {
      // Allocate a new one, which may fail the same way.
    }
  }
  const allocated_memory = allocate_shared_memory(initial_pages, maximum_pages);
  track(allocated_memory.memory);
  allocated.add(allocated_memory.memory);
  return allocated_memory;
}

/**
 * The user memories this worker holds, by memory_id, which names a memory
 * the same in every worker that holds it, and their sizes in bytes.
 */
export interface Held {
  memories: [id: string, bytes: number][];
  /** Which of them is the dead memory the worker keeps for its next thread. */
  spare: string | null;
}

function holding(): Held {
  const memories: Held["memories"] = [];
  for (const ref of held) {
    const memory = ref.deref();
    if (!memory) {
      held.delete(ref);
      continue;
    }
    // Another worker may have grown it: refresh the buffer first.
    memory.grow(0);
    memories.push([memory_id(memory), memory.buffer.byteLength]);
  }
  return { memories, spare: spare && memory_id(spare.memory) };
}

/** Whether this worker holds a memory that no thread will use again. */
function holds_dead(): boolean {
  return [...held].some((ref) => {
    const memory = ref.deref();
    return memory && memory !== spare?.memory && memory !== received?.memory;
  });
}

/** How often to ask for a collection before giving up, and how far apart. */
const COLLECT_ATTEMPTS = 10;
const COLLECT_RETRY_MS = 10;
let collect_timeout: ReturnType<typeof setTimeout> | undefined;
let on_collected: (() => void) | null = null;

/**
 * Has the engine collect the worker's dead memories, then calls back. That
 * takes some 5 ms, mostly on the engine's own threads, but it needs this
 * worker's event loop: a thread that starts meanwhile would stop it halfway.
 */
function collect(done: () => void): void {
  stop_collecting();
  if (!holds_dead()) return done();
  const finish = () => {
    stop_collecting();
    done();
  };
  let attempts = 0;
  const attempt = () => {
    if (attempts++ === COLLECT_ATTEMPTS) return finish();
    allocate();
    collect_timeout = setTimeout(attempt, COLLECT_RETRY_MS);
  };
  on_collected = () => {
    if (!holds_dead()) finish();
  };
  // WeakRef.deref() keeps a memory alive until the task that called it ends.
  collect_timeout = setTimeout(attempt, 0);
}

function stop_collecting(): void {
  clearTimeout(collect_timeout);
  on_collected = null;
}

/*
 * A shell forks the same memory again and again, and reaching a worker through
 * the page and instantiating the program take longer than copying the memory.
 * So the worker of a COPY clone that ended without an exec instantiates the
 * program once more, then waits a moment before it offers itself to the page.
 * If the parent forks again meanwhile, it wakes the worker itself, through
 * these words. One worker at a time waits for each parent.
 */
type NextFork = Int32Array<SharedArrayBuffer>;
const NEXT_FORK_STATE = 0;
const NEXT_FORK_NONE = 0;
const NEXT_FORK_WAITING = 1;
const NEXT_FORK_TAKEN = 2;
/** The parent ended or runs another image, and forks this memory no more. */
const NEXT_FORK_CLOSED = 3;
/** The new thread's part of its InitMessage, once taken. */
const NEXT_FORK_FN = 1;
const NEXT_FORK_ARG = 2;
const NEXT_FORK_SPAWN_WAIT = 3;
const NEXT_FORK_WORDS = 4;
const NEXT_FORK_WAIT_MS = 100;

/** The words of each image this worker forked from. */
const next_forks = new WeakMap<UserContext, NextFork>();

/** The program, instantiated on the spare for the next COPY clone. */
let next_user: UserSide | null = null;

/** Starts a COPY clone in the worker that waits for it, if one does. */
function wake_next_fork(next: NextFork, fn: number, arg: number, spawn_wait: number): boolean {
  if (Atomics.load(next, NEXT_FORK_STATE) !== NEXT_FORK_WAITING) return false;
  next[NEXT_FORK_FN] = fn;
  next[NEXT_FORK_ARG] = arg;
  next[NEXT_FORK_SPAWN_WAIT] = spawn_wait;
  const state = Atomics.compareExchange(next, NEXT_FORK_STATE, NEXT_FORK_WAITING, NEXT_FORK_TAKEN);
  if (state !== NEXT_FORK_WAITING) return false;
  Atomics.notify(next, NEXT_FORK_STATE);
  return true;
}

/** Lets go of the worker that waits for context to fork again. */
function close_next_fork(context: UserContext | null): void {
  const next = context && next_forks.get(context);
  if (!next) return;
  Atomics.store(next, NEXT_FORK_STATE, NEXT_FORK_CLOSED);
  Atomics.notify(next, NEXT_FORK_STATE);
}

/** Waits for the parent of the ended COPY clone to fork again, if it may. */
function wait_for_next_fork({ next_fork: next, ...init }: InitMessage): boolean {
  if (!next || !next_user || !received) return false;
  const { memory } = received;
  const settle = (from: number, to: number) =>
    Atomics.compareExchange(next, NEXT_FORK_STATE, from, to);
  if (settle(NEXT_FORK_NONE, NEXT_FORK_WAITING) !== NEXT_FORK_NONE) return false;
  // Not a timeout of waitAsync(): with one, WebKit can lose the parent's wake.
  const timeout = setTimeout(() => Atomics.notify(next, NEXT_FORK_STATE), NEXT_FORK_WAIT_MS);
  const waited = Atomics.waitAsync(next, NEXT_FORK_STATE, NEXT_FORK_WAITING);
  void Promise.resolve(waited.value).then(() => {
    clearTimeout(timeout);
    if (settle(NEXT_FORK_WAITING, NEXT_FORK_NONE) !== NEXT_FORK_TAKEN) {
      next_user = null;
      post_offer();
      return;
    }
    const fn = next[NEXT_FORK_FN]!;
    const arg = next[NEXT_FORK_ARG]!;
    const spawn_wait = next[NEXT_FORK_SPAWN_WAIT]!;
    Atomics.store(next, NEXT_FORK_STATE, NEXT_FORK_NONE);
    // Thrown here, an error would only reject a promise.
    queueMicrotask(() =>
      start({ ...init, fn, arg, spawn_wait, next_fork: next }, { ...init.user!, memory }),
    );
  });
  return true;
}

/** Frees this worker and its kernel instance of the ended thread, for another. */
function offer(kernel: Kernel, init: InitMessage): void {
  thread_ended = false;
  kernel.unbind();
  prewarmed = kernel;
  if (wait_for_next_fork(init)) return;
  next_user = null;
  post_offer();
}

function post_offer(): void {
  report_collections = true;
  postMessage({ type: "worker_idle", ...holding(), exec_handles: [...exec_modules.keys()] });
}

/** exec_prepare()'s answer that the image must run in a successor. */
const WASM_EXEC_PREPARE_SUCCESSOR = 1;

/**
 * The exec cache's images, by handle, as the page held them when this
 * worker's thread started, and those this worker compiled since. A cache hit
 * runs in place only in a worker that holds its image, and only as the first
 * exec of a thread that shares or copies a user context: a worker lets go of
 * the images once its thread can no longer use them, so that they do not
 * outlive the cache's eviction of them for as long as the thread lives.
 */
const exec_modules = new Map<number, WebAssembly.Module>();

/** Makes exec_modules the cache's images, adding those the page just sent. */
function update_exec_modules(handles: number[], added: [number, WebAssembly.Module][]) {
  const current = new Set(handles);
  for (const handle of exec_modules.keys()) {
    if (!current.has(handle)) exec_modules.delete(handle);
  }
  for (const [handle, module] of added) exec_modules.set(handle, module);
}

function user_imports({
  kernel_memory,
  get_kernel_instance,
  copies,
  context,
  copied,
}: {
  kernel_memory: WebAssembly.Memory;
  get_kernel_instance: () => Instance;
  /** The kernel instance's direct copies, which this task's copies hand over to. */
  copies: KernelCopies | null;
  /**
   * The user image this worker hosts, if any. Exec replaces the worker,
   * except in a CLONE_VM child, whose worker hosts its parent's memory until
   * it execs in place.
   */
  context: UserContext | null;
  /** Whether context is this worker's own copy, made for a COPY clone. */
  copied: boolean;
}): {
  context: UserContext | null;
  /** Whether context is still the COPY clone's snapshot. */
  is_copy: boolean;
  prepare(): void;
  /** Moves the image compiled for exec into its successor. */
  take_exec_image(): ExecImage | null;
  /** Records the successor that exec_handoff() starts. */
  set_successor(control: Int32Array<SharedArrayBuffer>): void;
  imports: Imports["user"];
} {
  // Values of enum wasm_handler_result in asm/wasm_imports.h.
  const WASM_HANDLER_ESCAPED = 1;

  let instance: WebAssembly.Instance | null = null;
  let pending_module_bytes: Uint8Array<ArrayBuffer> | null = null;
  let pending_image: ExecImage | null = null;
  /** The image exec_prepare() made ready for an exec in place. */
  let pending_context: UserContext | null = null;
  let pending_instance: WebAssembly.Instance | null = null;
  /**
   * Whether the context is still the COPY clone's snapshot, which its first
   * exec in place reuses, and the image exec_prepare() made ready for that.
   */
  let context_is_copy = copied;
  let pending_reuse: ExecImage | null = null;
  let successor: Int32Array<SharedArrayBuffer> | null = null;
  // One slot per nested SA_SIGINFO callback; null means its trampoline has
  // not requested the active signal payload yet.
  const siginfo_copy_results: (number | null)[] = [];
  // The exception a signal handler left through, such as a siglongjmp(). It
  // waits here while the kernel returns through the frames of the syscall
  // that delivered the signal, and user.rethrow resumes it beyond them.
  let escape: { error: unknown } | null = null;

  // Runs a handler, catching a wasm exception that would otherwise unwind the
  // kernel frames beneath it without running their epilogues. Only a thrown
  // WebAssembly.Exception, as siglongjmp() and C++ throw make, is an escape.
  // Traps, which may come from a nested syscall's kernel code, and the host's
  // own halts, which abandon those frames on purpose, pass through.
  function run_handler(handler: () => void): boolean {
    try {
      handler();
      return true;
    } catch (error) {
      if (!(error instanceof WebAssembly.Exception)) throw error;
      escape = { error };
      return false;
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

  function user_atomic_word(uaddr: number): Int32Array | null {
    const address = uaddr >>> 0;
    if (!context || (address & 3) !== 0) return null;

    const bytes = memory_bytes(context.memory, address, Int32Array.BYTES_PER_ELEMENT);
    return bytes ? new Int32Array(bytes.buffer, bytes.byteOffset, 1) : null;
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
      if (!context) return length;
      copies?.copied(context.memory);
      const destination = to >>> 0;
      const source = from >>> 0;
      const user = user_bytes(context.memory, source + length);
      const copied = user_extent(user, source, length);
      const kernel = kernel_bytes(destination + copied);
      if (destination + copied > kernel.length) return length;
      copy_bytes(kernel, destination, user, source, copied);
      return length - copied;
    },
    write(to, from, n) {
      const length = n >>> 0;
      if (!context) return length;
      copies?.copied(context.memory);
      const destination = to >>> 0;
      const source = from >>> 0;
      const user = user_bytes(context.memory, destination + length);
      const copied = user_extent(user, destination, length);
      const kernel = kernel_bytes(source + copied);
      if (source + copied > kernel.length) return length;
      copy_bytes(user, destination, kernel, source, copied);
      return length - copied;
    },
    write_zeroes(to, n) {
      const length = n >>> 0;
      if (!context) return length;
      copies?.copied(context.memory);
      const address = to >>> 0;
      const user = user_bytes(context.memory, address + length);
      const cleared = user_extent(user, address, length);
      if (cleared <= SMALL_COPY) {
        for (let i = address, end = address + cleared; i < end; i++) user[i] = 0;
      } else {
        user.fill(0, address, address + cleared);
      }
      return length - cleared;
    },
  };
  function call_start(): void {
    assert(instance);
    const { _start } = instance.exports;
    assert(typeof _start === "function", "_start not found");
    _start();
    throw new Error("_start reached the end without exiting");
  }
  let call_entry = call_start;

  function instantiate(context: UserContext): WebAssembly.Instance {
    const kernel_instance = get_kernel_instance();
    // Unset while the start function runs, during construction.
    let created: WebAssembly.Instance | null = null;
    created = new WebAssembly.Instance(context.module, {
      env: { memory: context.memory },
      linux: {
        // A direct wasm-to-wasm link with no JS frame. The kernel calls
        // user.unwind when an exec in place replaced this instance.
        syscall: kernel_instance.exports.syscall,
        get_thread_area: kernel_instance.exports.get_thread_area,
        copy_siginfo: (to: UserWord) => {
          const result = kernel_instance.exports.copy_siginfo(to);
          // An image prepared for exec has no handler of its own yet: its
          // start function must not report for the handler that is execing.
          if (instance !== created) return result;
          const current = siginfo_copy_results.length - 1;
          if (current >= 0) siginfo_copy_results[current] = result;
          return result;
        },
      },
    });
    outlive_instance(created, context.memory);
    return created;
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
    length: number,
    message = "Invalid function signature",
  ): Function {
    assert(instance);

    const { __indirect_function_table } = instance.exports;
    assert(__indirect_function_table instanceof WebAssembly.Table, "Invalid function table");

    const f = __indirect_function_table.get(user_word_number(fn));
    assert(typeof f === "function" && f.length === length, message);
    return f;
  }

  return {
    get context() {
      return context;
    },
    get is_copy() {
      return context_is_copy;
    },
    prepare() {
      if (context) instance = instantiate(context);
    },
    take_exec_image() {
      const image = pending_image;
      pending_image = null;
      return image;
    },
    set_successor(control) {
      assert(!successor, "exec successor already spawned");
      successor = control;
    },
    imports: {
      // program management:
      compile_begin(size) {
        pending_module_bytes = null;
        pending_image = null;
        pending_context = null;
        pending_instance = null;
        pending_reuse = null;
        try {
          pending_module_bytes = new Uint8Array(size >>> 0);
          return 0;
        } catch {
          return -12; // out of memory
        }
      },
      compile_write(buf, offset, size) {
        const source = buf >>> 0;
        const destination = offset >>> 0;
        const length = size >>> 0;
        const kernel_buffer = kernel_memory.buffer;
        if (
          !pending_module_bytes ||
          source > kernel_buffer.byteLength - length ||
          destination > pending_module_bytes.length - length
        ) {
          return -22; // invalid argument
        }
        pending_module_bytes.set(new Uint8Array(kernel_buffer, source, length), destination);
        return 0;
      },
      compile_end(maximum_memory_pages, image) {
        const bytes = pending_module_bytes;
        pending_module_bytes = null;
        if (!bytes) return -22; // invalid argument

        const rlimit_pages = maximum_memory_pages >>> 0;
        let module: WebAssembly.Module;
        let minimum: number;
        let declared_maximum: number;
        let maximum: number;
        try {
          const memories = read_wasm_memories(bytes);
          const memory_import = memories.imports[0];
          if (
            memories.definitions.length !== 0 ||
            memories.imports.length !== 1 ||
            !memory_import ||
            memory_import.module !== "env" ||
            memory_import.name !== "memory" ||
            memory_import.type.address !== "i32" ||
            !memory_import.type.shared ||
            memory_import.type.maximum === undefined
          ) {
            return -8; // exec format error
          }

          module = new WebAssembly.Module(bytes);
          if (!user_module_imports_supported(module, bytes, memory_import.type.address)) {
            return -8; // exec format error
          }

          minimum = Number(memory_import.type.minimum);
          declared_maximum = Number(memory_import.type.maximum);
          maximum = Math.min(declared_maximum, rlimit_pages);
        } catch {
          return -8; // exec format error
        }

        if (maximum < minimum) return -12; // out of memory

        // The worker that uses the memory allocates it, so that it is the
        // only one that ever references it: the successor, or this worker
        // for an exec in place.
        pending_image = { module, cached: null, minimum_pages: minimum, maximum_pages: maximum };
        // For the exec cache, which takes the image only once the page holds it.
        if (image) {
          const words = new Int32Array(kernel_memory.buffer, image >>> 0, EXEC_IMAGE_WORDS);
          words[EXEC_IMAGE_MINIMUM_PAGES] = minimum;
          words[EXEC_IMAGE_MAXIMUM_PAGES] = declared_maximum;
          const handle = words[EXEC_IMAGE_HANDLE]! >>> 0;
          exec_modules.set(handle, module);
          postMessage({
            type: "exec_cache_put",
            handle,
            module,
            image: image >>> 0,
          } satisfies WorkerMessage);
        }
        return 0;
      },
      exec_cached(handle, minimum_pages, maximum_pages) {
        pending_image = {
          module: null,
          cached: handle >>> 0,
          minimum_pages: minimum_pages >>> 0,
          maximum_pages: maximum_pages >>> 0,
        };
      },
      compile_abort() {
        pending_module_bytes = null;
        pending_image = null;
        pending_context = null;
        pending_instance = null;
        pending_reuse = null;
        release_successor(HANDOFF_ABORT);
      },
      exec_handoff() {
        assert(successor, "exec handoff without a successor");
        release_successor(HANDOFF_RUN);
        // The successor now runs on the task's kernel stack, and this
        // worker's thread has ended.
        thread_ended = true;
        throw HALT_KERNEL;
      },
      exec_prepare() {
        const image = pending_image;
        if (!image) return -22; // invalid argument
        if (!image.module) {
          // A cache hit runs here if this worker holds its image. Otherwise
          // the page sends it to a successor.
          const module = exec_modules.get(image.cached!);
          if (!module) return WASM_EXEC_PREPARE_SUCCESSOR;
          image.module = module;
          image.cached = null;
        }
        if (context_is_copy) {
          assert(context, "COPY clone without a context");
          // The snapshot's reservation must be exactly what the image, with
          // this exec's RLIMIT_AS, allows: a larger one exceeds the limit,
          // and a smaller one caps the image below its own maximum, so a
          // program that grows past the old image's reservation runs out of
          // memory. Otherwise keep the image for a successor.
          if (context.maximum_pages !== image.maximum_pages) {
            return WASM_EXEC_PREPARE_SUCCESSOR;
          }
          // The memory still holds the old image, which runs on if the exec
          // fails: exec_instantiate() replaces it, past the point of no
          // return.
          pending_image = null;
          pending_reuse = image;
          return 0;
        }
        pending_image = null;
        let next: UserContext;
        try {
          next = {
            module: image.module,
            ...allocate_user_memory(image.minimum_pages, image.maximum_pages),
          };
        } catch {
          return -12; // out of memory
        }
        // Instantiate now, so that a failure, such as a data segment past
        // the memory, fails the exec rather than the task.
        try {
          pending_instance = instantiate(next);
        } catch {
          return -8; // exec format error
        }
        pending_context = next;
        return 0;
      },
      exec_instantiate() {
        // The thread now owns its memory, so it execs in place no more.
        exec_modules.clear();
        close_next_fork(context);
        // The direct copies hold the memory being replaced.
        copies?.reset();
        if (pending_reuse) {
          assert(context, "exec in place reuse without a context");
          const image = pending_reuse;
          pending_reuse = null;
          context_is_copy = false;
          const { memory, maximum_pages } = context;
          context = { module: image.module!, memory, maximum_pages };
          instance = null;
          escape = null;
          call_entry = call_start;
          try {
            // Like a fresh memory, the image's must read as zero, including
            // the once-flag of the start function that initializes its data.
            zero_memory(memory);
            const pages = memory.buffer.byteLength / 0x10000;
            if (pages < image.minimum_pages) memory.grow(image.minimum_pages - pages);
            instance = instantiate(context);
          } catch {
            // The kernel kills the task: the exec has committed.
            return -8; // exec format error
          }
          return 0;
        }
        assert(pending_context && pending_instance, "exec in place without a prepared image");
        // Drop the parent's memory; its own worker keeps it alive.
        context = pending_context;
        instance = pending_instance;
        pending_context = null;
        pending_instance = null;
        // An escape from the replaced image has nowhere to go.
        escape = null;
        call_entry = call_start;
        return 0;
      },
      unwind() {
        // The kernel's syscall export calls this once an exec in place has
        // replaced the instance whose frames are still beneath it.
        throw HALT_USER;
      },
      call() {
        try {
          call_entry();
        } catch (error) {
          if (error === HALT_USER) return 1;
          if (error === HALT_KERNEL) throw error;
          console.error("error running user module:", error);
        }
        return 0;
      },
      switch_entry(fn, arg) {
        // This is called if this thread was created by a clone call,
        // so its entrypoint is a user-specified function.
        // The worker prepares an instance sharing the parent's user context
        // before the kernel enters this callback.

        assert(context);

        call_entry = () => {
          user_function(fn, 1)(arg);

          // throw new Error("thread entrypoint reached the end without exiting");
          console.warn("thread entrypoint reached the end without exiting");
        };
      },

      rethrow() {
        // The kernel's syscall export calls this after the syscall that ran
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
          return run_handler(() => f(sig)) ? 0 : WASM_HANDLER_ESCAPED;
        } catch (error) {
          throw guest_safe(error);
        }
      },
      call_siginfo_handler(trampoline, fn, sig) {
        siginfo_copy_results.push(null);
        let halted = false;
        try {
          try {
            const f = user_function(trampoline, 2, "Invalid siginfo trampoline");
            if (!run_handler(() => f(fn, sig))) return WASM_HANDLER_ESCAPED;
          } catch (error) {
            throw guest_safe(error);
          }
          return siginfo_copy_results.at(-1) ?? -22;
        } catch (error) {
          // After exec_handoff(), the successor owns the task: this worker
          // must not run kernel code again.
          halted = error === HALT_KERNEL;
          throw error;
        } finally {
          // Non-local exits can unwind the kernel callback before its C cleanup.
          try {
            if (!halted) get_kernel_instance().exports.clear_siginfo();
          } finally {
            siginfo_copy_results.pop();
          }
        }
      },

      // memory:
      ...js_copies,
      futex_atomic_op(oldval, uaddr, op, oparg) {
        const word = user_atomic_word(uaddr);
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
        const word = user_atomic_word(uaddr);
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
 * that failed.
 */
function take_user_context(
  init: InitMessage,
  user: UserContext | null,
): UserContext | null | undefined {
  const { copy, exec } = init;
  if (exec) {
    assert(!user && !copy, "exec successor with a user context");
    assert(exec.module, "exec successor without its image");
    try {
      return {
        module: exec.module,
        ...allocate_user_memory(exec.minimum_pages, exec.maximum_pages),
      };
    } catch {
      return undefined;
    }
  }
  if (!user) {
    assert(!copy, "user memory copy without a user context");
    return null;
  }
  user.memory.grow(0);
  track(user.memory);
  if (!copy) return user;

  // fork.c permits COPY only for a single-user mm, and the parent sleeps in
  // the kernel until this worker reports, so the source is stable. Allocate
  // here so the private backing store is owned by the destination isolate,
  // not the long-lived parent.
  try {
    const source = memory_bytes(user.memory, 0);
    if (!source) throw new RangeError("invalid source memory");
    const copied = allocate_user_memory(source.byteLength / 0x10000, user.maximum_pages);
    const destination = memory_bytes(copied.memory, 0, source.byteLength);
    if (!destination) throw new RangeError("invalid destination memory");
    // The fresh memory reads as zero, and a process's memory is mostly zero
    // (a shell's 17 MiB holds about 54 non-zero 4 KiB pages), so copy only
    // the non-zero pages: the others never become resident in the child.
    copy_nonzero_pages(user.memory, destination, source.byteLength);
    return { module: user.module, ...copied };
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

type UserSide = ReturnType<typeof user_imports>;
type UserImports = Imports["user"];

/** How many arguments each user import takes, which its forwarder passes on. */
const USER_IMPORT_ARITY: { [name in keyof UserImports]: Parameters<UserImports[name]>["length"] } =
  {
    compile_begin: 1,
    compile_write: 3,
    compile_end: 2,
    exec_cached: 3,
    compile_abort: 0,
    exec_handoff: 0,
    exec_prepare: 0,
    exec_instantiate: 0,
    unwind: 0,
    call: 0,
    switch_entry: 2,
    call_signal_handler: 2,
    rethrow: 0,
    call_siginfo_handler: 3,
    read: 3,
    write: 3,
    write_zeroes: 2,
    futex_atomic_op: 4,
    futex_atomic_cmpxchg: 4,
  };

// The thread's import that a forwarder calls.
type Cell = { f: Function };

/*
 * A forwarder that passes exactly its arguments: a rest parameter and a
 * spread call cost tens of ns more, on every call.
 */
function forwarder(cell: Cell, arity: number) {
  switch (arity) {
    case 0:
      return () => cell.f();
    case 1:
      return (a: unknown) => cell.f(a);
    case 2:
      return (a: unknown, b: unknown) => cell.f(a, b);
    case 3:
      return (a: unknown, b: unknown, c: unknown) => cell.f(a, b, c);
    case 4:
      return (a: unknown, b: unknown, c: unknown, d: unknown) => cell.f(a, b, c, d);
    default:
      throw new Error(`no forwarder for ${arity} arguments`);
  }
}

/**
 * A kernel instance and the thread it runs. A pooled worker makes its
 * instance while it waits for a thread. The instance's imports are fixed
 * when it is made, so its user imports forward to those of the thread that
 * bind() gives it.
 */
interface Kernel {
  memory: WebAssembly.Memory;
  instance: Instance;
  copies: KernelCopies | null;
  bind(user: UserSide): void;
  /** Lets go of the thread's user side, which references its memory. */
  unbind(): void;
}

function create_kernel(vmlinux: WebAssembly.Module, memory: WebAssembly.Memory): Kernel {
  let user: UserSide | null = null;
  const current = () => {
    assert(user, "kernel instance without a thread");
    return user;
  };
  const copies = KernelCopies.create(memory);
  const unbound = () => {
    throw new Error("kernel instance without a thread");
  };
  const cells = new Map<keyof UserImports, Cell>();
  const forwarded: Record<string, unknown> = {};
  for (const [name, arity] of Object.entries(USER_IMPORT_ARITY)) {
    const cell = { f: unbound };
    cells.set(name as keyof UserImports, cell);
    forwarded[name] = forwarder(cell, arity);
  }
  const instance: Instance = new WebAssembly.Instance(
    vmlinux,
    worker_imports(memory, () => instance, current, {
      ...(forwarded as UserImports),
      ...copies?.imports,
    }),
  ) as Instance;
  outlive_instance(instance, memory);
  return {
    memory,
    instance,
    copies,
    bind(next) {
      user = next;
      for (const [name, cell] of cells) cell.f = next.imports[name];
      copies?.bind(next.imports);
    },
    unbind() {
      user = null;
      for (const cell of cells.values()) cell.f = unbound;
      copies?.unbind();
    },
  };
}

/** The kernel instance a pooled worker made, until a thread takes it. */
let prewarmed: Kernel | null = null;

/** The kernel, from the page's first message to this worker. */
let machine: Machine | null = null;

/*
 * The user memory of this worker's last thread, by memory_id. A thread that
 * spawns a series of children, such as a shell, spawns them with the same
 * memory, often into the same reused workers. Only the last is kept, as it
 * keeps a COPY clone's source alive for as long as the clone runs.
 */
let received: { id: string; memory: WebAssembly.Memory } | null = null;
const memory_ids = new WeakMap<WebAssembly.Memory, string>();
const memory_id_prefix = Array.from(crypto.getRandomValues(new Uint32Array(2)), (word) =>
  word.toString(36),
).join("");
let next_memory_id = 0;

function receive_memory(id: string, memory: WebAssembly.Memory): void {
  memory_ids.set(memory, id);
  received = { id, memory };
}

function memory_id(memory: WebAssembly.Memory): string {
  let id = memory_ids.get(memory);
  if (id === undefined) {
    id = `${memory_id_prefix}:${next_memory_id++}`;
    memory_ids.set(memory, id);
  }
  return id;
}

function prewarm({ vmlinux, memory, exec_modules: modules }: PrewarmMessage) {
  machine = { vmlinux, memory };
  update_exec_modules(
    modules.map(([handle]) => handle),
    modules,
  );
  memory.grow(0);
  try {
    prewarmed = create_kernel(vmlinux, memory);
  } catch {
    // The thread instantiates the kernel itself and reports any failure.
  }
}

function kernel_user(kernel: Kernel, context: UserContext | null, copied: boolean): UserSide {
  return user_imports({
    kernel_memory: kernel.memory,
    get_kernel_instance: () => kernel.instance,
    copies: kernel.copies,
    context,
    copied,
  });
}

/**
 * Instantiates an ended COPY clone's program for the next one. This must come
 * before the memory is zeroed, or the start function writes the program's data.
 */
function instantiate_again(kernel: Kernel, context: UserContext): UserSide | null {
  try {
    const user = kernel_user(kernel, { ...context }, true);
    user.prepare();
    return user;
  } catch {
    return null;
  }
}

function start(init: InitMessage, user_context: UserContext | null) {
  const { fn, arg, exec, spawn_wait } = init;
  if (!init.user) {
    // Only a thread that shares or copies a user context execs in place, and
    // a thread without one has no use for the last thread's memory.
    exec_modules.clear();
    received = null;
  }
  if (init.machine) machine = init.machine;
  assert(machine, "a thread without the kernel");
  clearTimeout(spare_timeout);
  stop_collecting();
  let kernel = prewarmed;
  prewarmed = null;
  report_collections = false;
  const memory = kernel?.memory ?? machine.memory;
  // Refresh every WebAssembly.Memory received across a worker boundary
  // immediately, including any future additions to InitMessage. Chromium can
  // retain the fixed-length buffer wrapper captured before another isolate
  // grows it; grow(0) refreshes the wrapper before constructing any views.
  memory.grow(0);

  // A failed copy or allocation fails the clone or execve with ENOMEM, before
  // execve's point of no return.
  const context = take_user_context(init, user_context);
  // Of the threads that did not take the spare, only a CLONE_VM child may
  // still use it, for an exec in place.
  if (!init.user || init.copy) spare = null;
  if (!kernel) {
    try {
      kernel = create_kernel(machine.vmlinux, memory);
    } catch (error) {
      if (spawn_wait === null) throw error;
      report_spawn(memory, spawn_wait, -12);
      quit();
      return;
    }
  }
  const { instance } = kernel;
  const ready = next_user;
  next_user = null;
  const user =
    ready && ready.context!.memory === context?.memory
      ? ready
      : kernel_user(kernel, context ?? null, init.copy);
  kernel.bind(user);
  try {
    if (context === undefined) throw new RangeError("user memory allocation failed");
    if (user !== ready) user.prepare();
  } catch (error) {
    if (spawn_wait === null) throw error;
    report_spawn(memory, spawn_wait, -12, instance);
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
    if (error !== HALT_KERNEL) throw error;
    // The machine may have ended instead.
    if (thread_ended) {
      close_next_fork(user.context);
      if (init.next_fork && user.is_copy) next_user = instantiate_again(kernel, user.context!);
      keep_spare(user.context);
      // Or the spare of a past thread, which a CLONE_VM child kept.
      if (spare) spare_timeout = setTimeout(release_spare, SPARE_IDLE_MS);
      offer(kernel, init);
    }
  }
}

/** A stack of a cpu's worker ended: see stacks.ts. */
function stack_ended(error: unknown): boolean {
  if (error !== HALT_KERNEL) {
    // Thrown here, it would only reject a promise.
    queueMicrotask(() => {
      throw error;
    });
    return false;
  }
  // The machine may have ended instead.
  const ended = thread_ended;
  thread_ended = false;
  return ended;
}

function worker_imports(
  memory: WebAssembly.Memory,
  get_instance: () => Instance,
  /** The user side of the thread the instance runs. */
  current: () => UserSide,
  user: UserImports,
) {
  return {
    env: { memory },
    boot: {
      get_devicetree: unavailable,
      get_initramfs: unavailable,
      get_initrd: unavailable,
    },
    user,
    kernel: kernel_imports({
      is_worker: true,
      memory,
      ...stack_imports(get_instance, stack_ended),
      spawn_worker(fn, arg, name, user_memory, context, spawn_wait) {
        if (user_memory === UserMemory.None) {
          postMessage({ type: "spawn_kernel_worker", name, fn, arg });
          return 0;
        }

        let exec: ExecSuccessor | null = null;
        if (user_memory === UserMemory.Exec) {
          const image = current().take_exec_image();
          if (!image) return -22; // invalid argument
          exec = { ...image, control: new Int32Array(new SharedArrayBuffer(4)) };
        }

        if (context && user_memory === UserMemory.Share) shared.add(context.memory);

        let next_fork: NextFork | null = null;
        if (context && user_memory === UserMemory.Copy) {
          next_fork = next_forks.get(context) ?? null;
          if (next_fork && wake_next_fork(next_fork, fn, arg, spawn_wait!)) return 0;
          next_fork ??= new Int32Array(new SharedArrayBuffer(4 * NEXT_FORK_WORDS));
          next_forks.set(context, next_fork);
        }

        const direct = new MessageChannel();
        postMessage(
          {
            type: "spawn_worker",
            name,
            port: direct.port1,
            exec_in_place: context !== null,
            ...(exec?.cached != null ? { exec_cached: exec.cached } : {}),
          },
          [direct.port1],
        );
        direct.port2.postMessage({
          type: "init",
          fn,
          arg,
          user: context && {
            module: context.module,
            maximum_pages: context.maximum_pages,
            memory_id: memory_id(context.memory),
          },
          copy: user_memory === UserMemory.Copy,
          spawn_wait,
          exec,
          next_fork,
        } satisfies InitMessage);
        if (context) {
          direct.port2.postMessage({ memory: context.memory } satisfies UserMemoryMessage);
        }

        // Never wait here: the new worker may not start until another worker
        // exits. For COPY and EXEC the kernel sleeps on spawn_wait, which the
        // new worker completes; an exec that fails later aborts the successor.
        if (exec) current().set_successor(exec.control);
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
      get_user_context() {
        return current().context;
      },
      halt_worker() {
        thread_ended = true;
      },
      exec_cache_drop(handle) {
        postMessage({ type: "exec_cache_drop", handle });
      },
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
    const message = raw as
      | InitMessage
      | ForwardedInitMessage
      | PrewarmMessage
      | QuitMessage
      | ReleaseMessage
      | DropSpareMessage;

    if (message.type === "quit") {
      quit();
      return;
    }

    if (message.type === "release") {
      report_collections = false;
      drop_spare();
      received = null;
      collect(() => (holds_dead() ? quit() : post_offer()));
      return;
    }

    if (message.type === "drop_spare") {
      release_spare();
      return;
    }

    if (message.type === "prewarm") {
      prewarm(message);
      return;
    }

    // Initial workers receive InitMessage directly from the page. Workers
    // spawned by another worker receive their InitMessage over this port, which
    // works around a WebKit bug reclaiming shared Wasm memory across JS VMs.
    if (message.type === "forwarded_init") {
      const { port, exec_module } = message;
      if (message.machine) machine = message.machine;
      update_exec_modules(message.exec_handles, message.exec_modules);
      let init: InitMessage | null = null;
      const begin = (user: UserContext | null) => {
        stop_listening();
        port.close();
        start(init!, user);
      };
      const stop_listening = listen_endpoint(port, {
        message(data) {
          if (init) {
            // The user memory, which this worker did not hold.
            const { memory } = data as UserMemoryMessage;
            receive_memory(init.user!.memory_id, memory);
            begin({ ...init.user!, memory });
            return;
          }
          init = data as InitMessage;
          if (init.exec && exec_module) init.exec.module = exec_module;
          const { user } = init;
          if (!user) return begin(null);
          if (received?.id !== user.memory_id) return;
          begin({ ...user, memory: received.memory });
        },
      });
      port.start();
      return;
    }

    assert(message.user === null, "a user context from the page");
    start(message, null);
  },
});

// The page holds its messages to a web worker until this one: see spawn.ts.
if (!getBuiltinModule) post_endpoint(endpoint, { type: "started" } satisfies StartedMessage);
