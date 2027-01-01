// SPDX-License-Identifier: MIT

import { type DeviceTreeNode, generate_devicetree } from "./devicetree.ts";
import { platform } from "../platform.ts";
import {
  machinePlugin,
  type MachinePlugin,
  type MachinePluginInput,
  type MachineSetup,
} from "./plugin.ts";
import type { VirtioDevice } from "../virtio/index.ts";
import { assert, unreachable } from "../assert.ts";
import { asyncDispose } from "../disposal.ts";
import { read_wasm_memories } from "./wasm_binary.ts";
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
import type { ForwardedInitMessage, InitMessage, WorkerMessage } from "./worker.ts";

type MaybePromise<T> = T | PromiseLike<T>;

/** The resources and boot configuration of a Linux machine. */
export interface BootMachineOptions {
  /** Virtual CPUs to boot, one Web Worker each. */
  cpus: number;
  /** Kernel command-line arguments, appended after `console=hvc0`. */
  args?: readonly string[];
  /** Plugins to configure in array order before the machine boots. */
  plugins?: readonly MachinePluginInput[];
  /** Initial ramdisk loaded into memory and passed to the kernel. */
  initcpio?: MaybePromise<ArrayBufferView>;
  /** Aborting gives up booting, or pulls the plug on a running machine. */
  signal?: AbortSignal;
}

/** How a machine ended. After a reboot, boot another machine with new devices. */
export type MachineExit =
  | { readonly reason: "poweroff" | "reboot" | "kill" }
  | { readonly reason: "crash"; readonly error: unknown };

/**
 * A booted Linux machine: one shared WebAssembly memory, one Web Worker per
 * virtual CPU, and its virtio devices.
 */
export interface Machine extends AsyncDisposable {
  /** The machine's physical memory. */
  readonly memory: WebAssembly.Memory;
  /**
   * Resolves once the machine has ended. It never rejects, so check `reason`.
   *
   * After a poweroff or reboot, every device has closed. A kill or crash does
   * not wait for them, because their I/O may be stalled: before using a disk's
   * storage again, wait for its `device.virtio.closed`.
   */
  readonly exited: Promise<MachineExit>;
  /**
   * Pulls the plug, without shutting the guest down. Writes that the guest has
   * not flushed are lost, so use `guest.shutdown()` when they matter.
   */
  close(): Promise<void>;
}

export class MachinePanicError extends Error {
  constructor() {
    super("kernel panic");
    this.name = "MachinePanicError";
  }
}

async function read_resources() {
  const { bytes, module: vmlinux } = await platform.read_wasm(
    new URL("../../vmlinux.wasm", import.meta.url),
  );

  const memory = read_wasm_memories(bytes).imports[0]!.type;
  const section = (name: string) => WebAssembly.Module.customSections(vmlinux, name)[0]!;
  const sections = JSON.parse(new TextDecoder().decode(section(".linux.sections")));
  const initramfs = new Uint8Array(section(".linux.initramfs"));

  return {
    vmlinux,
    memory,
    sections,
    initramfs,
  };
}

/** Joins cpio archives. The kernel expects each to start on a 4-byte boundary. */
function join_archives(archives: readonly ArrayBufferView[]) {
  const align = (size: number) => Math.ceil(size / 4) * 4;
  const joined = new Uint8Array(
    archives.reduce((size, archive) => size + align(archive.byteLength), 0),
  );
  let offset = 0;
  for (const { buffer, byteOffset, byteLength } of archives) {
    joined.set(new Uint8Array(buffer, byteOffset, byteLength), offset);
    offset += align(byteLength);
  }
  return joined;
}

let resources: ReturnType<typeof read_resources> | undefined;
function load_resources() {
  return (resources ??= read_resources().catch((error: unknown) => {
    // Let the next boot try again.
    resources = undefined;
    throw error;
  }));
}

const PAGE_SIZE = 0x10000;
// Leave the final wasm32 page out so the physical-memory size fits in u32.
const KERNEL_MEMORY_MAXIMUM_PAGES = 0xffff;

/**
 * Boots the packaged kernel and resolves once it is running: the devices
 * are live and the kernel is executing from then on. What runs next is up
 * to the initramfs and kernel command line.
 *
 * In a browser the page must be cross-origin isolated, because the
 * machine's memory is shared between workers.
 *
 * @example
 * ```ts
 * const machine = await bootMachine({
 *   cpus: navigator.hardwareConcurrency,
 *   initcpio: initramfs,
 *   plugins: [
 *     consoleDevice(input, output),
 *     entropyDevice(),
 *     blockDevice(disk),
 *   ],
 * });
 * const exit = await machine.exited;
 * ```
 */
export async function bootMachine(options: BootMachineOptions): Promise<Machine> {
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
  const args = [...(options.args ?? [])];
  const devices: VirtioDevice[] = [];
  const archives: ArrayBufferView[] = [];
  const plugins: MachinePlugin[] = [];
  // One object for the whole machine, so that plugins can recognise it.
  const setup: MachineSetup = {
    bootConsole: boot_console,
    args: { add: (...next) => void args.push(...next) },
    devices: { add: (...next) => void devices.push(...next) },
    initramfs: { add: (...next) => void archives.push(...next) },
  };
  try {
    for (const input of options.plugins ?? []) {
      if ("virtio" in input) {
        devices.push(input);
        continue;
      }
      const plugin = machinePlugin in input ? input[machinePlugin]() : input;
      plugins.push(plugin);
      await plugin.configure(setup);
    }
  } catch (error) {
    await new VirtioBus(devices).close().catch(() => {});
    // Close the stream so a bootConsole() pipe ends and releases its output.
    boot_console_close();
    throw error;
  }
  const { signal } = options;
  const bus = new VirtioBus(devices);
  /** How to end each running worker. */
  const workers = new Set<() => Promise<void>>();
  const exited = Promise.withResolvers<MachineExit>();
  /** Resolves when a kill or a crash ends the wait for devices to close. */
  const interrupted = Promise.withResolvers<void>();
  let result: MachineExit | undefined;

  const boot_console_write = (message: ArrayBuffer) => {
    // Boot output is diagnostic and synchronous from the kernel's point of
    // view. Discard it unless a plugin attached a reader before boot.
    if (!boot_console_closed && boot_console.locked) {
      boot_console_controller.enqueue(new Uint8Array(message));
    }
  };

  const end = (exit: MachineExit) => {
    const abrupt = exit.reason === "kill" || exit.reason === "crash";
    if (abrupt) interrupted.resolve();
    if (result) {
      // Devices were still closing after a poweroff or a reboot.
      if (abrupt && (result.reason === "poweroff" || result.reason === "reboot")) result = exit;
      return;
    }
    result = exit;
    boot_console_close();
    const terminated = Promise.all(Array.from(workers, (terminate) => terminate())).catch(fail);
    const closed = bus.close().catch(fail);
    void Promise.all([terminated, Promise.race([closed, interrupted.promise])]).then(() => {
      signal?.removeEventListener("abort", kill);
      exited.resolve(result!);
    });
  };
  const fail = (error: unknown) => end({ reason: "crash", error });
  const kill = () => end({ reason: "kill" });

  const start = async (): Promise<Machine | undefined> => {
    signal?.throwIfAborted();
    bus.validate();
    const { sections, vmlinux, initramfs, memory: memory_type } = await load_resources();
    if (options.initcpio) archives.unshift(await options.initcpio);
    if (result) return;
    const { memory: wasm_memory, maximum_pages } = allocate_shared_memory(
      Number(memory_type.minimum),
      KERNEL_MEMORY_MAXIMUM_PAGES,
    );

    const devicetree: DeviceTreeNode = {
      "#address-cells": 1,
      "#size-cells": 1,
      chosen: {
        "rng-seed": crypto.getRandomValues(new Uint8Array(64)),
        bootargs: `console=hvc0 ${args.join(" ")}`,
        ncpus: options.cpus,
        ...(platform.sleep_can_hang && { "limit-sleep": undefined }),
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

    // The kernel asks for a blob's size with no buffer, then for its contents.
    const boot_blob = (blob: Uint8Array) => (buf: number, size: number) => {
      if (size !== 0) new Uint8Array(wasm_memory.buffer, buf >>> 0, size >>> 0).set(blob);
      return blob.byteLength;
    };

    // The imports must exist before instantiation returns the instance they
    // call back into, but they only run once exports.boot() starts the kernel.
    let instance: Instance;
    const trigger_irq = (irq: number) => {
      // A device can finish a request after the machine has ended.
      if (!result) instance.exports.trigger_irq(irq);
    };

    const start_worker = (name: string, init: InitMessage | ForwardedInitMessage) => {
      if (result) return;
      const worker = platform.spawn_worker(name);
      const stop_listening = platform.listen(worker, {
        message(raw) {
          const message = raw as WorkerMessage;
          switch (message.type) {
            case "spawn_worker":
              try {
                start_worker(message.name, {
                  type: "forwarded_init",
                  port: message.port,
                });
              } catch (error) {
                fail(error);
              }
              break;
            case "boot_console_write":
              boot_console_write(message.message);
              break;
            case "boot_console_close":
              boot_console_close();
              break;
            case "terminate_machine":
              switch (message.reason) {
                case MachineTerminationReason.Clean:
                  end({ reason: "poweroff" });
                  break;
                case MachineTerminationReason.Reboot:
                  end({ reason: "reboot" });
                  break;
                case MachineTerminationReason.Panic:
                  fail(new MachinePanicError());
                  break;
                default:
                  fail(new Error(`unknown machine termination reason: ${message.reason}`));
              }
              break;
            case "trigger_irq":
              // A COPY clone or exec successor that has no kernel instance
              // still has to wake the kernel sleeping on its spawn wait.
              trigger_irq(message.irq);
              break;
            case "run_on_main":
              instance.exports.__indirect_function_table.get(message.fn >>> 0)!(message.arg);
              break;
            case "worker_exit": {
              // The worker closes itself after posting this message. Calling
              // terminate() here races that orderly shutdown and leaks the
              // worker's address-space reservations in WebKit.
              workers.delete(terminate);
              break;
            }
            default:
              unreachable(message);
          }
        },
        error: fail,
      });
      const terminate = async () => {
        stop_listening();
        await worker.terminate();
      };
      workers.add(terminate);
      worker.postMessage(init, init.type === "forwarded_init" ? [init.port] : undefined);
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
      start_worker(name, {
        type: "init",
        fn,
        arg,
        vmlinux,
        memory: wasm_memory,
        user,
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
      env: { memory: wasm_memory },
      boot: {
        get_devicetree: boot_blob(generate_devicetree(devicetree)),
        get_initramfs: boot_blob(initramfs),
        get_initrd: boot_blob(join_archives(archives)),
      },
      kernel: kernel_imports({
        memory: wasm_memory,
        spawn_worker,
        boot_console_write,
        boot_console_close,
        terminate_machine: unavailable,
        run_on_main: unavailable,
        get_user_context: unavailable,
        worker_exit: unavailable,
      }),
      user: {
        compile_begin: unavailable,
        compile_write: unavailable,
        compile_end: unavailable,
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
        memory_size: unavailable,
        put: unavailable,
        get: unavailable,
        futex_atomic_op: unavailable,
        futex_atomic_cmpxchg: unavailable,
      },
      virtio: bus.attach({
        memory: wasm_memory,
        on_error: fail,
        trigger_irq,
      }),
    } satisfies Imports;

    instance = (await WebAssembly.instantiate(vmlinux, imports)) as Instance;
    if (result) return;
    instance.exports.boot();

    const close = async () => {
      kill();
      await exited.promise;
    };
    const machine: Machine = {
      memory: wasm_memory,
      exited: exited.promise,
      close,
      [asyncDispose]: close,
    };
    for (const plugin of plugins) await plugin.booted?.(machine);
    return machine;
  };

  signal?.addEventListener("abort", kill, { once: true });
  try {
    // Loading the kernel or an archive cannot be interrupted, so an abort does
    // not wait for it.
    const machine = await Promise.race([start(), exited.promise.then(() => undefined)]);
    signal?.throwIfAborted();
    if (machine) return machine;
    const exit = await exited.promise;
    throw exit.reason === "crash" ? exit.error : new Error(`machine ended: ${exit.reason}`);
  } catch (error) {
    fail(error);
    await exited.promise;
    throw error;
  }
}
