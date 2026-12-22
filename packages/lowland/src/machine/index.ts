// SPDX-License-Identifier: MIT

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
import {
  close_failed_boot_devices,
  configure_machine,
  run_machine_booted,
} from "./plugin-internal.ts";
import type { MachinePlugin } from "./plugin.ts";
import { assert, unreachable } from "./util.ts";
import { read_wasm_memories, type WasmMemoryType } from "./wasm_binary.ts";
import { VirtioBus } from "./virtio/bus.ts";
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
  WorkerMessage,
} from "./worker.ts";

export {
  bootConsole,
  type KernelArguments,
  type MachineDevices,
  type MachineInitramfs,
  type MachinePlugin,
  type MachineSetup,
} from "./plugin.ts";
export type { Device } from "./virtio/device.ts";
export { type ErrnoCode, SystemError } from "./error.ts";
export {
  blockDevice,
  type BlockDevice,
  type BlockDeviceOptions,
  type BlockStorage,
} from "./virtio/block.ts";
export {
  type DiskFileHandle,
  type DiskSource,
  diskStorage,
  type DiskStorageOptions,
} from "./disk.ts";
export { type Endpoint, serveDevice, serveDeviceError, workerDevice } from "./virtio/remote.ts";
export { type ConsoleDevice, consoleDevice } from "./virtio/console.ts";
export { entropyDevice } from "./virtio/entropy.ts";
export {
  type FS,
  type FSAttributes,
  type FSCreateContext,
  type FSDirectoryEntry,
  type FSDeviceOptions,
  type FSSetAttributes,
  type FSStat,
  type FSTimestamp,
  fileSystemDevice,
} from "./virtio/fs.ts";
export {
  type EthernetDevice,
  ethernetDevice,
  type EthernetDeviceOptions,
  type EthernetNetwork,
  ethernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "./virtio/net.ts";
export {
  type VsockConnection,
  type VsockDevice,
  vsockDevice,
  type VsockListener,
} from "./virtio/vsock.ts";
export {
  createNetwork,
  type Network,
  type NetworkAddress,
  type NetworkAttachment,
  type NetworkOptions,
  type TcpConnection,
  type TcpConnectOptions,
  type TcpSession,
  type UdpConnection,
  type UdpConnectOptions,
} from "./network/network.ts";
export { guestFetchHandler } from "./network/guest-fetch-handler.ts";
export { hostFetchNetwork } from "./network/host-fetch-network.ts";

/** The resources and boot configuration of a Linux machine. */
export interface BootMachineOptions {
  /** Virtual CPUs to boot, one Web Worker each. */
  cpus: number;
  /** Kernel command-line arguments, appended after `console=hvc0`. */
  args?: readonly string[];
  /**
   * Plugins to configure in array order before the machine boots. They add
   * the devices, kernel arguments, and initramfs archives. The machine owns
   * devices passed here from the start of the call, even if boot fails.
   */
  plugins?: readonly MachinePlugin[];
  /**
   * What a reboot does. `"restart"`, the default, boots a fresh kernel on the
   * same devices, as QEMU does: the devices are reset rather than configured
   * again, and every plugin's `booted` hook runs again. `"exit"` ends the
   * machine with the exit reason `"reboot"`, like QEMU's `-no-reboot`.
   */
  reboot?: "restart" | "exit";
  /**
   * Bounds of the cache of compiled executables, which a boot keeps so that
   * running a program again skips compiling it. `false` turns it off.
   */
  execCache?: ExecCacheOptions | false;
  /**
   * Web Workers to keep started ahead of the threads that need them, so that
   * a clone or exec takes a worker that is ready instead of waiting for one
   * to start. An idle worker has also made its instance of the kernel, so
   * the thread it gets starts at once. A worker whose thread ended returns to
   * the pool for another, within limits on the dead user memories the pool's
   * workers hold until their engine collects them. An idle worker costs an
   * engine isolate and a kernel instance, a few MB. The default is the
   * number of CPUs plus two; 0 turns the pool off.
   */
  workerPool?: number;
}

/**
 * How a machine ended. `"poweroff"` covers a halt too. `"reboot"` happens
 * only with `reboot: "exit"`. `"crash"` is a kernel panic, as a
 * {@link MachinePanicError}, or a failure on the host, such as a device's.
 */
export type MachineExit =
  | { readonly reason: "poweroff" | "kill" }
  | { readonly reason: "reboot" }
  | { readonly reason: "crash"; readonly error: unknown };

/**
 * A booted Linux machine: one shared WebAssembly memory, one Web Worker per
 * virtual CPU, and its virtio devices.
 *
 * @example Stop a temporary machine when a scope ends
 * ```ts
 * await using machine = await bootMachine({ cpus: 1, plugins });
 * ```
 */
export interface Machine extends AsyncDisposable {
  /** The machine's physical memory. A reboot replaces it. */
  readonly memory: WebAssembly.Memory;
  /**
   * Settles once the machine has ended, however it ended: the guest powered
   * off, it was killed, or it crashed. It never rejects.
   */
  readonly exited: Promise<MachineExit>;
  /**
   * Resolves after the next guest-initiated reboot and all its `booted` hooks.
   * Read this before triggering a reboot. It rejects if the machine ends first.
   */
  readonly nextBoot: Promise<void>;
  /** True from the guest's restart request through the new boot's hooks. */
  readonly rebooting: boolean;
  /**
   * Pulls the plug: stops the machine at once. Writes that the guest has not
   * flushed are lost.
   */
  kill(): void;
  /** Calls `kill()` and waits for `exited`. For a clean shutdown, use the guest agent. */
  [Symbol.asyncDispose](): Promise<void>;
}

export class MachinePanicError extends Error {
  constructor() {
    super("kernel panic");
    this.name = "MachinePanicError";
  }
}

async function read_resources() {
  const { bytes, module: vmlinux } = await platform.load_wasm(
    new URL("../../assets/vmlinux.wasm", import.meta.url),
  );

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

let resources: ReturnType<typeof read_resources> | undefined;
const load_resources = () => (resources ??= read_resources());

const PAGE_SIZE = 0x10000;

/*
 * Workers whose threads ended return to the idle pool, which they may grow
 * to this many times its size: the pool refills as soon as a spawn takes a
 * worker, before that worker's thread ends.
 */
const REUSE_LIMIT = 2;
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
 * Boots the packaged kernel and resolves once it is running: the devices
 * are live and the kernel is executing from then on. What runs next is up
 * to the plugins' initramfs archives and the kernel command line.
 *
 * In a browser the page must be cross-origin isolated, because the
 * machine's memory is shared between workers.
 *
 * @example
 * ```ts
 * const machine = await bootMachine({
 *   cpus: navigator.hardwareConcurrency,
 *   plugins: [
 *     { configure: (setup) => setup.initramfs.add(initramfs) },
 *     consoleDevice(input, output),
 *     entropyDevice(),
 *     blockDevice(disk),
 *   ],
 * });
 * ```
 */
export async function bootMachine(options: BootMachineOptions): Promise<Machine> {
  const inputs = [...(options.plugins ?? [])];
  const pool_size = options.workerPool ?? options.cpus + 2;
  if (!Number.isInteger(pool_size) || pool_size < 0) {
    await close_failed_boot_devices(inputs);
    throw new TypeError(`workerPool must be a whole number, not ${String(options.workerPool)}`);
  }
  if (options.reboot !== undefined && options.reboot !== "restart" && options.reboot !== "exit") {
    await close_failed_boot_devices(inputs);
    throw new TypeError(`reboot must be "restart" or "exit", not ${String(options.reboot)}`);
  }
  let boot_console_controller!: ReadableStreamDefaultController<Uint8Array>;
  let boot_console_closed = false;
  const boot_console = new ReadableStream<Uint8Array>({
    start(controller) {
      boot_console_controller = controller;
    },
    cancel() {
      boot_console_closed = true;
    },
  });
  // Closing is skipped once a reader cancelled the stream, which would throw.
  const boot_console_close = () => {
    if (boot_console_closed) return;
    boot_console_closed = true;
    boot_console_controller.close();
  };
  let configured;
  try {
    configured = await configure_machine(options.args ?? [], inputs, boot_console);
  } catch (error) {
    // Close the stream so a bootConsole() pipe ends and releases its output.
    boot_console_close();
    throw error;
  }
  const { lifetime } = configured;
  const bus = new VirtioBus(configured.devices);
  // Each boot is a generation. A restarted machine ignores whatever the
  // previous kernel's workers still post.
  let generation = 0;
  let workers = new Set<WorkerHandle>();
  // Each boot has its own: the kernel's keys hold only within a boot.
  let exec_modules: ExecModules | undefined;
  const new_exec_modules = () => {
    exec_modules?.clear();
    exec_modules = new ExecModules();
    return exec_modules;
  };
  const exec_cache_bootargs = exec_cache_args(options.execCache);
  let wasm_memory!: WebAssembly.Memory;
  let machine!: Machine;

  let exit: MachineExit | undefined;
  const exited = Promise.withResolvers<MachineExit>();
  let restarting = false;
  // Set when the new kernel reboots while its booted hooks still run.
  let reboot_again = false;
  let next_boot = Promise.withResolvers<void>();

  const boot_console_write = (message: ArrayBuffer) => {
    // Boot output is diagnostic and synchronous from the kernel's point of
    // view. Discard it unless a plugin attached a reader before boot.
    if (!boot_console_closed && boot_console.locked) {
      boot_console_controller.enqueue(new Uint8Array(message));
    }
  };

  const terminate_workers = async () => {
    const current = workers;
    workers = new Set();
    exec_modules?.clear();
    await Promise.all(Array.from(current, (worker) => worker.terminate()));
  };

  // Ends the machine once. A power-off waits for the devices to close, which
  // flushes their storage. A kill or a crash does not wait for them, because
  // a request stuck in host storage would keep the machine from ending.
  const kill_requested = Promise.withResolvers<void>();
  // What the machine will report, until it has ended.
  let result: MachineExit | undefined;
  const end = (outcome: MachineExit) => {
    if (exit) {
      if (outcome.reason === "kill") kill_requested.resolve();
      // A device that fails while an orderly end waits for it makes a crash.
      else if (outcome.reason === "crash" && result && result.reason !== "crash") result = outcome;
      return;
    }
    exit = result = outcome;
    lifetime.abort(outcome.reason === "crash" ? outcome.error : undefined);
    generation++;
    const orderly = outcome.reason === "poweroff" || outcome.reason === "reboot";
    if (!orderly) kill_requested.resolve();
    void (async () => {
      try {
        await terminate_workers();
      } catch (error) {
        if (orderly) result = { reason: "crash", error };
      }
      const devices = bus.close();
      const closed = await Promise.race([
        devices.then(
          () => undefined,
          (error: unknown) => ({ error }),
        ),
        kill_requested.promise.then(() => "killed" as const),
      ]);
      if (closed === "killed") {
        void devices.catch(() => {});
        if (result!.reason !== "crash") result = { reason: "kill" };
      } else if (closed && result!.reason !== "crash") {
        result = { reason: "crash", error: closed.error };
      }
      const ended = result!;
      result = undefined;
      boot_console_close();
      next_boot.reject(new Error(`the machine ended instead of rebooting: ${ended.reason}`));
      exited.resolve(ended);
    })();
  };
  void next_boot.promise.catch(() => {});
  const fail = (error: unknown) => end({ reason: "crash", error });
  const kill = () => end({ reason: "kill" });

  // The same devices, reset, under a fresh kernel and memory, and every
  // booted hook again.
  const restart = () => {
    if (exit) return;
    // Messages from the kernel being replaced are dropped by generation, so
    // a reboot reported while restarting comes from the new kernel, which
    // is already halting. Boot again once its hooks have finished.
    if (restarting) {
      reboot_again = true;
      return;
    }
    generation++;
    restarting = true;
    void (async () => {
      await terminate_workers();
      await bus.detach();
      if (exit) return;
      await boot_kernel();
      await run_machine_booted(inputs, machine);
    })().then(
      () => {
        if (exit) return;
        restarting = false;
        if (reboot_again) {
          reboot_again = false;
          restart();
          return;
        }
        const booted = next_boot;
        next_boot = Promise.withResolvers();
        void next_boot.promise.catch(() => {});
        booted.resolve();
      },
      (error) => {
        if (!exit) fail(error);
      },
    );
  };

  const boot_kernel = async () => {
    const { sections, vmlinux, initramfs, memory: memory_type } = await load_resources();
    const boot_generation = generation;
    const cache = new_exec_modules();
    const pages = kernel_initial_pages(memory_type);
    const allocated = allocate_shared_memory(pages, KERNEL_MEMORY_MAXIMUM_PAGES);
    const { maximum_pages } = allocated;
    const memory = allocated.memory;
    assert(memory.buffer.byteLength === pages * PAGE_SIZE);
    const current = () => !exit && boot_generation === generation;

    const devicetree: DeviceTreeNode = {
      "#address-cells": 1,
      "#size-cells": 1,
      chosen: {
        "rng-seed": crypto.getRandomValues(new Uint8Array(64)),
        bootargs: ["console=hvc0", ...exec_cache_bootargs, ...configured.args].join(" "),
        ncpus: options.cpus,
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
      const pool = workers;
      const worker = spawner.spawn_worker(name, {
        on_message(raw) {
          if (!current()) return;
          const message = raw as WorkerMessage;
          switch (message.type) {
            case "spawn_worker":
              try {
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
              } catch (error) {
                fail(error);
              }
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
              // The kernel's console has taken over. The stream stays open
              // for the early output of the boots after a reboot.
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
                  if (options.reboot === "exit") end({ reason: "reboot" });
                  else restart();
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
              booted_instance.exports.__indirect_function_table.get(message.fn >>> 0)!(message.arg);
              break;
            case "worker_idle":
              // A worker whose thread ended keeps its kernel instance for
              // another, which saves starting a worker and instantiating the
              // kernel. But it holds the user memories of its past threads
              // until it collects them, which may be never if its next
              // thread lives on, so reused workers hold a bounded total.
              // A spare, the dead memory a worker keeps for its next thread,
              // gives way instead: the page keeps a worker if it would
              // without its spare, then asks the longest idle workers to
              // drop theirs until the spares fit too. The engines that bound
              // the memories collect a dropped spare promptly.
              holding.set(worker, { memories: message.memories, spare: message.spare });
              if (current() && idle.length < REUSE_LIMIT * pool_size && within_limit(false)) {
                // The worker drops images when its thread cannot use them.
                held.set(worker, new Set(message.exec_handles));
                idle.push(worker);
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
              } else {
                holding.delete(worker);
                worker.post({ type: "quit" } satisfies QuitMessage);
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
              pool.delete(worker);
              holding.delete(worker);
              break;
            }
            default:
              unreachable(message);
          }
        },
        on_error(error) {
          if (current()) fail(error);
        },
      });
      pool.add(worker);
      return worker;
    };

    // Starts workers for the pool off the critical path: a spawn takes one
    // that has already started, or starts its own if none is left.
    // The workers the page has sent the kernel, which their threads run.
    const has_machine = new WeakSet<WorkerHandle>();
    let refilling = false;
    const refill = () => {
      refilling = false;
      while (current() && idle.length < pool_size) {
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
      const worker = idle.pop() ?? create_worker(name);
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
      if (!refilling && idle.length < pool_size) {
        refilling = true;
        setTimeout(refill, 0);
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
        get_initrd: boot_blob(memory, configured.initramfs, "Initramfs"),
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
          booted_instance.exports.trigger_irq(irq);
        },
      }),
    } satisfies Imports;

    booted_instance = (await WebAssembly.instantiate(vmlinux, imports)) as Instance;
    if (!current()) return;
    wasm_memory = memory;
    // The kernel's first threads can take these as they boot.
    refill();
    booted_instance.exports.boot();
  };

  machine = {
    get memory() {
      return wasm_memory;
    },
    exited: exited.promise,
    kill,
    get rebooting() {
      return restarting && !exit;
    },
    get nextBoot() {
      return next_boot.promise;
    },
    async [Symbol.asyncDispose]() {
      kill();
      await exited.promise;
    },
  };

  register_exec_modules(machine, () => exec_modules?.size ?? 0);
  try {
    await boot_kernel();
    await run_machine_booted(inputs, machine);
  } catch (error) {
    if (!exit) fail(error);
    await exited.promise;
    throw error;
  }
  return machine;
}
