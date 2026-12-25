// SPDX-License-Identifier: MIT

/// <reference lib="esnext.disposable" preserve="true" />

import { type DeviceTreeNode, generate_devicetree } from "./devicetree.ts";
import {
  EXEC_IMAGE_IRQ,
  EXEC_IMAGE_PUBLISHED,
  EXEC_IMAGE_WORDS,
  exec_cache_args,
  type ExecCacheOptions,
  ExecModules,
  register_exec_modules,
} from "./exec-cache.ts";
import { platform } from "./platform.ts";
import { spawner, type WorkerHandle } from "./spawn.ts";
import { stack_switching } from "./stacks.ts";
import { boot_inputs } from "./config.ts";
import type { Device, InitramfsArchive } from "../virtio/index.ts";
import { assert, unreachable } from "../internal/assert.ts";
import { read_wasm_memories, type WasmMemoryType } from "./wasm_binary.ts";
import { VirtioBus } from "./bus.ts";
import {
  allocate_shared_memory,
  type Imports,
  type Instance,
  kernel_imports,
  MachineTerminationReason,
  type UserContext,
  UserMemory,
} from "./wasm.ts";
import type {
  DropSpareMessage,
  ForwardedInitMessage,
  Held,
  InitMessage,
  PrewarmMessage,
  QuitMessage,
  ReleaseMessage,
  WorkerMessage,
} from "./worker.ts";
import { asyncDispose } from "../internal/disposal.ts";

export {
  type Device,
  type Endpoint,
  type InitramfsArchive,
  RxQueue,
  serveDevice,
  serveDeviceError,
  type VirtioContext,
  type VirtioDevice,
  type VirtioDriver,
  type VirtioTransport,
  virtioDevice,
  type Virtqueue,
  type VirtqueueBuffer,
  type VirtqueueChain,
  workerDevice,
} from "../virtio/index.ts";
export type { ExecCacheOptions } from "./exec-cache.ts";
export { type ErrnoCode, SystemError } from "../internal/error.ts";

/** The resources and boot configuration of a Linux machine. */
export interface BootMachineOptions {
  /** Number of virtual CPUs, from 1 to 64. Choose explicitly to set guest parallelism. */
  readonly cpus: number;
  /** Live hardware and boot contributions, in device-tree order.
   * Ownership transfers on call, even if validation or boot fails.
   */
  readonly devices?: readonly Device[];
  /** Appended after `console=hvc0` and device arguments. */
  readonly args?: readonly string[];
  /** Additional uncompressed newc archives, unpacked after device archives.
   * Later files replace earlier files at the same path.
   */
  readonly initramfs?: readonly InitramfsArchive[];
  /** Early kernel diagnostics. The caller owns the stream and keeps it open. */
  readonly bootConsole?: WritableStream<Uint8Array>;
  /** Abort startup or pull the plug on a running machine. */
  readonly signal?: AbortSignal;
  /** Advanced override for a matching build of Lowland's kernel. The Wasm ABI
   * is private to this runtime version and has no stability guarantees.
   */
  readonly kernel?: URL;
  /** Optional host runtime tuning. */
  readonly runtime?: {
    /**
     * Bounds of the cache of compiled executables, which a boot keeps so that
     * running a program again skips compiling it. `false` turns it off.
     */
    readonly execCache?: ExecCacheOptions | false;
    /**
     * Web Workers to keep started ahead of the threads that need them, so that
     * a clone or exec takes a worker that is ready instead of waiting for one
     * to start. An idle worker has also made its instance of the kernel, so
     * the thread it gets starts at once. A worker whose thread ended returns to
     * the pool for another, and ends once the machine has not needed it for a few
     * seconds. It first frees the dead user memories it holds if the pool's workers
     * hold too many. An idle worker costs an engine isolate and a kernel instance, a
     * few MB, so a machine that starts no threads for a few seconds keeps at most
     * two. The default is the number of CPUs plus two; 0 turns the pool off.
     */
    readonly workerPool?: number;
  };
}

/** A reboot ends this machine. An embedder can boot fresh devices in response. */
export type MachineExit =
  | { readonly reason: "poweroff" | "reboot" | "kill" }
  | { readonly reason: "crash"; readonly error: unknown };

/** One execution of the kernel. */
export interface Machine extends AsyncDisposable {
  /** Physical memory shared by the kernel workers. */
  readonly memory: WebAssembly.Memory;
  /** Never rejects. Poweroff and reboot wait for devices to close. A kill or
   * crash stops execution without waiting for stalled I/O. In that case use
   * `device.virtio.closed` to wait for a particular backend.
   */
  readonly exited: Promise<MachineExit>;
  /** Pulls the plug: stops the machine at once, without shutting the guest
   * down. Writes the guest has not flushed are lost, so call
   * `guest.shutdown()` instead when its data matters. `await using` calls this
   * as the scope ends.
   */
  close(): Promise<void>;
}

export class MachinePanicError extends Error {
  constructor() {
    super("kernel panic");
    this.name = "MachinePanicError";
  }
}

async function read_resources(url: URL) {
  const { bytes, module: vmlinux } = await platform.load_wasm(url);

  const memories = read_wasm_memories(bytes);
  assert(
    memories.imports.length === 1 && memories.definitions.length === 0,
    "Kernel must define exactly one imported memory",
  );
  const memory = memories.imports[0]!;
  assert(
    memory.module === "env" && memory.name === "memory",
    "Kernel memory must be imported as env.memory",
  );
  assert(
    memory.type.address === "i32" && memory.type.shared,
    "Kernel memory must be a shared memory32",
  );

  const custom_section = (name: string) => {
    const sections = WebAssembly.Module.customSections(vmlinux, name);
    const section = sections[0];
    assert(section && sections.length === 1, `Missing custom section: ${name}`);
    return section;
  };

  const sections = JSON.parse(new TextDecoder().decode(custom_section(".linux.sections")));
  const initramfs = new Uint8Array(custom_section(".linux.initramfs"));

  return {
    vmlinux,
    memory: memory.type,
    sections,
    initramfs,
  };
}

/** Explains a kernel from another version, which would only give a LinkError. */
function check_imports(vmlinux: WebAssembly.Module, imports: WebAssembly.Imports) {
  for (const { module, name } of WebAssembly.Module.imports(vmlinux))
    if (imports[module]?.[name] === undefined)
      throw new Error(
        `the kernel is from another version of lowland: it imports ${module}.${name}, which this ` +
          "one doesn't have (in a checkout, run `pnpm artifacts` from the root to update it)",
      );
}

let resources: ReturnType<typeof read_resources> | undefined;
function load_resources(kernel?: URL) {
  if (kernel) return read_resources(kernel);
  return (resources ??= read_resources(new URL("../../assets/vmlinux.wasm", import.meta.url)).catch(
    (error) => {
      resources = undefined;
      throw error;
    },
  ));
}

const PAGE_SIZE = 0x10000;

/** The kernel's CONFIG_NR_CPUS. The worker pool starts more than one worker per CPU. */
const MAX_CPUS = 64;

/*
 * A worker whose thread ended waits for another, however many already do. It
 * costs less than while it ran, and a build that ran this many threads at once
 * will again. It goes once the machine has not needed it for this long. A
 * machine that starts no thread at all keeps only a few, enough for a shell to
 * run a command.
 */
const POOL_TRIM_MS = 5000;
const QUIET_POOL_SIZE = 2;
// Leave the final wasm32 page out so the physical-memory size fits in u32.
const KERNEL_MEMORY_MAXIMUM_PAGES = 0xffff;

function kernel_initial_pages(memory: WasmMemoryType): number {
  const maximum = BigInt(KERNEL_MEMORY_MAXIMUM_PAGES);
  assert(
    memory.minimum <= maximum && memory.maximum !== undefined && memory.maximum >= maximum,
    "Kernel memory limits are incompatible with a 4 GiB - 64 KiB memory",
  );
  return Number(memory.minimum);
}

/**
 * The kernel pulls each boot blob with the device tree's convention: called
 * with (0, 0) it asks for the size, then it copies into a buffer it allocated.
 */
function boot_blob(memory: WebAssembly.Memory, blob: Uint8Array, name: string) {
  return (buf: number, size: number) => {
    const address = buf >>> 0;
    const capacity = size >>> 0;
    if (address === 0 && capacity === 0) return blob.byteLength;
    assert(capacity >= blob.byteLength, `${name} truncated`);
    new Uint8Array(memory.buffer).set(blob, address);
    return blob.byteLength;
  };
}

/**
 * Start one kernel. The promise resolves when execution starts. Applications
 * decide when their guest is ready. In browsers the page must be cross-origin
 * isolated so workers can share the machine's memory.
 *
 * @example
 * ```ts
 * await using machine = await bootMachine({
 *   cpus: 2,
 *   initramfs: [archive],
 *   devices: [consoleDevice(input, output), entropyDevice(), blockDevice(disk)],
 * });
 * const exit = await machine.exited;
 * ```
 */
export async function bootMachine(options: BootMachineOptions): Promise<Machine> {
  const bus = new VirtioBus(options.devices ?? []);
  const { cpus, signal, runtime } = options;
  const workers = new Set<WorkerHandle>();
  const exited = Promise.withResolvers<MachineExit>();
  const interrupt = Promise.withResolvers<void>();
  let result: MachineExit | undefined;
  let exec_modules: ExecModules | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let trim_timer: ReturnType<typeof setTimeout> | undefined;

  const kill = () => end({ reason: "kill" });
  const fail = (error: unknown) => end({ reason: "crash", error });
  const current = () => !result;

  function end(outcome: MachineExit) {
    // A caller may still pull the plug while an orderly exit drains devices.
    if (result) {
      if (
        (result.reason === "poweroff" || result.reason === "reboot") &&
        (outcome.reason === "kill" || outcome.reason === "crash")
      ) {
        result = outcome;
        interrupt.resolve();
      }
      return;
    }
    result = outcome;
    clearTimeout(trim_timer);
    writer?.releaseLock();
    writer = undefined;
    exec_modules?.clear();
    const terminated = Promise.allSettled(
      Array.from(workers, async (worker) => worker.terminate()),
    );
    workers.clear();
    const closed = bus.close().catch(fail);
    if (outcome.reason === "kill" || outcome.reason === "crash") interrupt.resolve();
    void (async () => {
      for (const status of await terminated) {
        if (status.status === "rejected") fail(status.reason);
      }
      await Promise.race([closed, interrupt.promise]);
      signal?.removeEventListener("abort", kill);
      exited.resolve(result!);
    })();
  }

  // Early output is diagnostic. Never stall the kernel on a blocked sink.
  const boot_console_write = (message: ArrayBuffer) => {
    void writer?.write(new Uint8Array(message)).catch(() => {});
  };

  const start = async () => {
    const inputs = boot_inputs(options);
    // Observe all contributed promises even when validation fails synchronously.
    void inputs.initramfs.catch(() => {});
    signal?.throwIfAborted();
    bus.validate();
    if (!Number.isSafeInteger(cpus) || cpus < 1 || cpus > MAX_CPUS) {
      throw new TypeError(`cpus must be a whole number from 1 to ${MAX_CPUS}`);
    }
    const pool_size = runtime?.workerPool ?? cpus + 2;
    if (!Number.isSafeInteger(pool_size) || pool_size < 0) {
      throw new TypeError("workerPool must be a nonnegative whole number");
    }
    writer = options.bootConsole?.getWriter();
    const cache = new ExecModules();
    exec_modules = cache;
    const [{ sections, vmlinux, initramfs, memory: memory_type }, initrd] = await Promise.all([
      load_resources(options.kernel),
      inputs.initramfs,
    ]);
    if (!current()) return;
    const pages = kernel_initial_pages(memory_type);
    const allocated = allocate_shared_memory(pages, KERNEL_MEMORY_MAXIMUM_PAGES);
    const { maximum_pages } = allocated;
    const memory = allocated.memory;
    assert(memory.buffer.byteLength === pages * PAGE_SIZE);

    const devicetree: DeviceTreeNode = {
      "#address-cells": 1,
      "#size-cells": 1,
      chosen: {
        "rng-seed": crypto.getRandomValues(new Uint8Array(64)),
        bootargs: inputs.args,
        ncpus: cpus,
        ...(stack_switching ? { "stack-switching": undefined } : {}),
      },
      aliases: {},
      memory: {
        device_type: "memory",
        reg: [0, maximum_pages * PAGE_SIZE],
      },
      "reserved-memory": {
        "#address-cells": 1,
        "#size-cells": 1,
        ranges: undefined,
      },
    };

    Object.assign(devicetree, bus.describe());
    (devicetree.chosen as DeviceTreeNode).sections = sections;

    const generated_devicetree = generate_devicetree(devicetree);

    // The imports must exist before instantiation returns the instance they
    // call back into, but they only run once exports.boot() starts the kernel.
    let booted_instance: Instance | undefined;

    // Started workers waiting for a thread, newest last. Each makes its
    // kernel instance while it waits, or kept the one of its last thread.
    const idle: WorkerHandle[] = [];
    // What each reused worker holds, idle or not: see worker_idle below.
    const holding = new Map<WorkerHandle, Held>();
    // Whether the reused workers hold no more than the limit, with or
    // without their spares. Workers share memories, as the children of a
    // shell borrow its memory, and each counts once.
    const within_limit = (spares: boolean) => {
      const sizes = new Map<string, number>();
      for (const { memories, spare } of holding.values()) {
        for (const [id, bytes] of memories) {
          if (spares || id !== spare) sizes.set(id, Math.max(bytes, sizes.get(id) ?? 0));
        }
      }
      let bytes = 0;
      for (const size of sizes.values()) bytes += size;
      const limit = platform.held_memory_limit;
      return sizes.size <= limit.memories && bytes <= limit.bytes;
    };
    // The handles of the exec cache images each worker holds. A worker gets
    // the images with its thread, so that a cache hit can run in place, but
    // cloning a Module into a worker costs a few µs: send each one once,
    // and most of them to a pooled worker before its thread.
    const held = new WeakMap<WorkerHandle, Set<number>>();

    const create_worker = (name: string): WorkerHandle => {
      const worker = spawner.spawn_worker(name, {
        on_message(raw) {
          if (!current()) return;
          try {
            const message = raw as WorkerMessage;
            switch (message.type) {
              case "spawn_worker":
                start_worker(message.name, {
                  type: "forwarded_init",
                  port: message.port,
                  ...(message.exec_cached !== undefined
                    ? { exec_module: cache.take(message.exec_cached) }
                    : {}),
                  exec_modules: [],
                  exec_handles: [],
                  exec_in_place: message.exec_in_place,
                });
                break;
              case "spawn_kernel_worker":
                spawn_worker(message.fn, message.arg, message.name, UserMemory.None, null);
                break;
              case "exec_cache_put": {
                // The kernel takes the image only once the page holds it.
                cache.put(message.handle, message.module);
                held.get(worker)?.add(message.handle);
                const image = new Int32Array(memory.buffer, message.image >>> 0, EXEC_IMAGE_WORDS);
                Atomics.store(image, EXEC_IMAGE_PUBLISHED, 1);
                assert(booted_instance);
                booted_instance.exports.trigger_irq(Atomics.load(image, EXEC_IMAGE_IRQ));
                break;
              }
              case "exec_cache_drop":
                cache.drop(message.handle);
                break;
              case "boot_console_write":
                boot_console_write(message.message);
                break;
              case "boot_console_close":
                writer?.releaseLock();
                writer = undefined;
                break;
              case "terminate_machine":
                switch (message.reason) {
                  case MachineTerminationReason.Clean:
                    end({ reason: "poweroff" });
                    break;
                  case MachineTerminationReason.Panic:
                    fail(new MachinePanicError());
                    break;
                  case MachineTerminationReason.Reboot:
                    end({ reason: "reboot" });
                    break;
                  default:
                    fail(new Error(`unknown machine termination reason: ${message.reason}`));
                }
                break;
              case "trigger_irq":
                // A COPY clone or exec successor that has no kernel instance
                // still has to wake the kernel sleeping on its spawn wait.
                assert(booted_instance);
                booted_instance.exports.trigger_irq(message.irq);
                break;
              case "run_on_main":
                assert(booted_instance);
                booted_instance.exports.__indirect_function_table.get(message.fn >>> 0)!(
                  message.arg,
                );
                break;
              case "worker_idle":
                // A worker whose thread ended keeps its kernel instance for
                // another, which saves starting a worker and instantiating the
                // kernel. But it may hold user memories, and holds them for as
                // long as its next thread lives, so reused workers hold a
                // bounded total. Over that, it offers itself again without
                // them: turning away a worker that holds none frees nothing.
                // A spare, the dead memory a worker keeps for its next thread,
                // gives way instead: the page keeps a worker if it would
                // without its spare, then asks the longest idle workers to
                // drop theirs until the spares fit too.
                holding.set(worker, { memories: message.memories, spare: message.spare });
                if (pool_size === 0) {
                  holding.delete(worker);
                  worker.post({ type: "quit" } satisfies QuitMessage);
                } else if (message.memories.length > 0 && !within_limit(false)) {
                  holding.delete(worker);
                  worker.post({ type: "release" } satisfies ReleaseMessage);
                } else {
                  // The worker drops images when its thread cannot use them.
                  held.set(worker, new Set(message.exec_handles));
                  idle.push(worker);
                  trim_timer ??= setTimeout(trim, POOL_TRIM_MS);
                  for (const other of idle) {
                    if (within_limit(true)) break;
                    const { memories, spare } = holding.get(other) ?? {};
                    if (!memories || spare == null) continue;
                    other.post({ type: "drop_spare" } satisfies DropSpareMessage);
                    holding.set(other, {
                      memories: memories.filter(([id]) => id !== spare),
                      spare: null,
                    });
                  }
                }
                break;
              case "worker_held":
                // From an idle worker, which may have taken a thread since.
                if (holding.has(worker)) {
                  const spare = idle.includes(worker) ? message.spare : null;
                  holding.set(worker, { memories: message.memories, spare });
                }
                break;
              case "worker_exit": {
                // The worker closes itself after posting this message. Calling
                // terminate() here races that orderly shutdown and leaks the
                // worker's address-space reservations in WebKit.
                workers.delete(worker);
                holding.delete(worker);
                break;
              }
              default:
                unreachable(message);
            }
          } catch (error) {
            fail(error);
          }
        },
        on_error(error) {
          if (current()) fail(error);
        },
      });
      workers.add(worker);
      return worker;
    };

    // Starts workers for the pool off the critical path: a spawn takes one
    // that has already started, or starts its own if none is left.
    // The workers the page has sent the kernel, which their threads run.
    const has_machine = new WeakSet<WorkerHandle>();
    let refilling = false;
    // How many workers to keep started, and when a thread last took one.
    let target = pool_size;
    let last_start = 0;
    // The fewest workers that waited at once since the last trim, all of
    // which the machine did without.
    let unused = 0;
    const trim = () => {
      const quiet = performance.now() - last_start >= POOL_TRIM_MS;
      if (quiet) target = Math.min(pool_size, QUIET_POOL_SIZE);
      // The longest idle workers, which nothing has taken.
      for (const worker of idle.splice(0, Math.max(0, Math.min(unused, idle.length - target)))) {
        holding.delete(worker);
        worker.post({ type: "quit" } satisfies QuitMessage);
      }
      unused = idle.length;
      const settled = quiet && idle.length <= target;
      trim_timer = settled ? undefined : setTimeout(trim, POOL_TRIM_MS);
    };
    const refill = () => {
      refilling = false;
      while (current() && idle.length < target) {
        const worker = create_worker("lowland");
        const exec_modules = cache.entries();
        held.set(worker, new Set(exec_modules.map(([handle]) => handle)));
        worker.post({ type: "prewarm", vmlinux, memory, exec_modules } satisfies PrewarmMessage);
        has_machine.add(worker);
        idle.push(worker);
      }
    };

    const start_worker = (name: string, init: InitMessage | ForwardedInitMessage) => {
      if (!current()) return;
      if (idle.length === 0) target = pool_size;
      last_start = performance.now();
      trim_timer ??= setTimeout(trim, POOL_TRIM_MS);
      const worker = idle.pop() ?? create_worker(name);
      unused = Math.min(unused, idle.length);
      // Its thread takes its spare or drops it, but a CLONE_VM child keeps
      // it for an exec in place, as long as it lives: count it then.
      const reused = holding.get(worker);
      if (reused?.spare != null) {
        const { memories, spare } = reused;
        const keeps = init.type === "forwarded_init" && init.exec_in_place;
        holding.set(worker, {
          memories: keeps ? memories : memories.filter(([id]) => id !== spare),
          spare: null,
        });
      }
      if (!has_machine.has(worker)) {
        init.machine = { vmlinux, memory };
        has_machine.add(worker);
      }
      if (init.type === "forwarded_init") {
        // The worker drops the images the cache no longer holds, or all of
        // them for a thread that cannot use them.
        if (init.exec_in_place) {
          init.exec_modules = cache.entries(held.get(worker));
          init.exec_handles = cache.handles();
        }
        held.set(worker, new Set(init.exec_handles));
      }
      worker.post(init, init.type === "forwarded_init" ? [init.port] : undefined);
      if (!refilling && idle.length < target) {
        refilling = true;
        setTimeout(() => {
          try {
            refill();
          } catch (error) {
            fail(error);
          }
        }, 0);
      }
    };

    const spawn_worker = (
      fn: number,
      arg: number,
      name: string,
      user_memory: UserMemory,
      user: UserContext | null,
    ) => {
      // COPY and EXEC originate only from userspace in a worker; never block
      // the browser's main agent waiting for another worker's allocation.
      assert(user_memory === UserMemory.None || user_memory === UserMemory.Share);
      // The page has no user context of its own to share.
      assert(user === null, "a user context on the main thread");
      start_worker(name, {
        type: "init",
        fn,
        arg,
        user: null,
        copy: false,
        spawn_wait: null,
        exec: null,
        next_fork: null,
      });
      return 0;
    };

    const unavailable = () => {
      throw new Error("not available on main thread");
    };

    const imports = {
      env: { memory },
      boot: {
        get_devicetree: boot_blob(memory, generated_devicetree, "Device tree"),
        get_initramfs: boot_blob(memory, initramfs, "Built-in initramfs"),
        get_initrd: boot_blob(memory, initrd, "Initramfs"),
      },
      kernel: kernel_imports({
        is_worker: false,
        memory,
        spawn_worker,
        boot_console_write,
        boot_console_close() {},
        terminate_machine: unavailable,
        run_on_main: unavailable,
        get_user_context: unavailable,
        halt_worker: unavailable,
        exec_cache_drop: (handle) => cache.drop(handle),
        start_stack: unavailable,
        switch_stack: unavailable,
      }),
      user: {
        compile_begin: unavailable,
        compile_write: unavailable,
        compile_end: unavailable,
        exec_cached: unavailable,
        compile_abort: unavailable,
        exec_handoff: unavailable,
        exec_prepare: unavailable,
        exec_instantiate: unavailable,
        unwind: unavailable,
        call: unavailable,
        switch_entry: unavailable,
        call_signal_handler: unavailable,
        rethrow: unavailable,
        call_siginfo_handler: unavailable,
        read: unavailable,
        write: unavailable,
        write_zeroes: unavailable,
        futex_atomic_op: unavailable,
        futex_atomic_cmpxchg: unavailable,
      },
      virtio: bus.attach({
        memory,
        on_error: fail,
        trigger_irq(irq) {
          // A device can complete a request after a kill.
          if (!current()) return;
          assert(booted_instance);
          try {
            booted_instance.exports.trigger_irq(irq);
          } catch (error) {
            fail(error);
          }
        },
      }),
    } satisfies Imports;

    check_imports(vmlinux, imports);
    booted_instance = (await WebAssembly.instantiate(vmlinux, imports)) as Instance;
    if (!current()) return;
    // The kernel's first threads can take these as they boot.
    refill();
    booted_instance.exports.boot();
    const close = async () => {
      kill();
      await exited.promise;
    };
    const machine: Machine = {
      memory,
      exited: exited.promise,
      close,
      [asyncDispose]: close,
    };
    register_exec_modules(machine, () => cache.size);
    return machine;
  };

  try {
    signal?.addEventListener("abort", kill, { once: true });
    // An archive, fetch or compilation can be uninterruptible. Its eventual
    // completion must never attach devices or launch workers after cancellation.
    const machine = await Promise.race([start(), exited.promise.then(() => undefined)]);
    signal?.throwIfAborted();
    if (machine) return machine;
    const exit = await exited.promise;
    if (exit.reason === "crash") throw exit.error;
    throw new Error(`machine ended during boot: ${exit.reason}`);
  } catch (error) {
    fail(error);
    await exited.promise;
    throw error;
  }
}
