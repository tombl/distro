// SPDX-License-Identifier: MIT

/// <reference lib="esnext.disposable" preserve="true" />

import { type DeviceTreeNode, generate_devicetree } from "./devicetree.ts";
import { platform } from "./platform.ts";
import { spawner, type WorkerHandle } from "./spawn.ts";
import { boot_inputs } from "./config.ts";
import type { Device, InitramfsArchive } from "../virtio/index.ts";
import { assert, unreachable } from "../internal/assert.ts";
import { VirtioBus } from "./bus.ts";
import {
  allocate_shared_memory,
  type Imports,
  type Instance,
  kernel_imports,
  MachineTerminationReason,
  type Modules,
  pick_modules,
  type UserContext,
  UserMemory,
} from "./wasm.ts";
import type { ForwardedInitMessage, InitMessage, WorkerMessage } from "./worker.ts";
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
  const { module: vmlinux } = await platform.load_wasm(url);

  const custom_section = (name: string) => {
    const sections = WebAssembly.Module.customSections(vmlinux, name);
    const section = sections[0];
    assert(section && sections.length === 1, `Missing custom section: ${name}`);
    return section;
  };

  const {
    memory_pages: [minimum_pages],
    ...sections
  } = JSON.parse(new TextDecoder().decode(custom_section(".linux.sections")));
  const initramfs = new Uint8Array(custom_section(".linux.initramfs"));

  return {
    vmlinux,
    minimum_pages: minimum_pages as number,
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

// Leave the final wasm32 page out so the physical-memory size fits in u32.
const KERNEL_MEMORY_MAXIMUM_PAGES = 0xffff;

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
  const { cpus, signal } = options;
  const workers = new Set<WorkerHandle>();
  const exited = Promise.withResolvers<MachineExit>();
  const interrupt = Promise.withResolvers<void>();
  let result: MachineExit | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;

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
    writer?.releaseLock();
    writer = undefined;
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
    writer = options.bootConsole?.getWriter();
    const [{ sections, vmlinux, initramfs, minimum_pages: pages }, initrd] = await Promise.all([
      load_resources(options.kernel),
      inputs.initramfs,
    ]);
    if (!current()) return;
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

    /** The compiled programs that the kernel wants kept. */
    const modules: Modules = new Map();

    const start_worker = (name: string, init: InitMessage | ForwardedInitMessage) => {
      if (!current()) return;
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
                  modules:
                    message.modules === "all"
                      ? modules
                      : pick_modules(message.modules, (handle) => modules.get(handle)),
                });
                break;
              case "module_put": {
                modules.set(message.handle, message.module);
                // The kernel's struct wasm_publish.
                const publish = new Int32Array(memory.buffer, message.publish, 2);
                Atomics.store(publish, 1, 1);
                assert(booted_instance);
                booted_instance.exports.trigger_irq(publish[0]!);
                break;
              }
              case "module_drop":
                modules.delete(message.handle);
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
              case "worker_exit": {
                // The worker closes itself after posting this message. Calling
                // terminate() here races that orderly shutdown and leaks the
                // worker's address-space reservations in WebKit.
                workers.delete(worker);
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
      worker.post(init, init.type === "forwarded_init" ? [init.port] : undefined);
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
        vmlinux,
        memory,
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
        get_initrd: boot_blob(memory, initrd, "Initramfs"),
      },
      kernel: kernel_imports({
        memory,
        spawn_worker,
        boot_console_write,
        boot_console_close() {},
        terminate_machine: unavailable,
        run_on_main: unavailable,
        get_user_context: unavailable,
        worker_exit: unavailable,
        module_drop: (handle) => void modules.delete(handle >>> 0),
      }),
      user: {
        compile: unavailable,
        module_held: unavailable,
        space_new: unavailable,
        space_enter: unavailable,
        space_drop: unavailable,
        instantiate: unavailable,
        clear: unavailable,
        exec_handoff: unavailable,
        unwind: unavailable,
        call: unavailable,
        call_signal_handler: unavailable,
        rethrow: unavailable,
        call_siginfo_handler: unavailable,
        read: unavailable,
        write: unavailable,
        write_zeroes: unavailable,
        put: unavailable,
        get: unavailable,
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
