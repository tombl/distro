// SPDX-License-Identifier: MIT

import { type DeviceTreeNode, generate_devicetree } from "./devicetree.ts";
import { platform, type WorkerEndpoint } from "../platform.ts";
import {
  machinePlugin,
  type MachinePlugin,
  type MachinePluginInput,
  type MachineSetup,
} from "./plugin.ts";
import type { VirtioDevice } from "../virtio/index.ts";
import { assert, unreachable } from "../assert.ts";
import { asyncDispose, dispose } from "../disposal.ts";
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
import type { ForwardedInitMessage, InitMessage, StartMessage, WorkerMessage } from "./worker.ts";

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
}

/**
 * A booted Linux machine: one shared WebAssembly memory, one Web Worker per
 * virtual CPU, and its virtio devices.
 */
export interface Machine extends Disposable, AsyncDisposable {
  /** The machine's physical memory. */
  readonly memory: WebAssembly.Memory;
  /** Settles when closed, rejecting if the machine failed unexpectedly. */
  readonly closed: Promise<void>;
  /** Idempotently shuts down the workers and owned devices. */
  close(): void;
}

export class MachinePanicError extends Error {
  constructor() {
    super("kernel panic");
    this.name = "MachinePanicError";
  }
}

async function read_resources() {
  const vmlinux = await platform.read_wasm(new URL("../../vmlinux.wasm", import.meta.url));

  const section = (name: string) => WebAssembly.Module.customSections(vmlinux, name)[0]!;
  const {
    memory_pages: [minimum_pages],
    ...sections
  } = JSON.parse(new TextDecoder().decode(section(".linux.sections")));
  const initramfs = new Uint8Array(section(".linux.initramfs"));

  return {
    vmlinux,
    minimum_pages,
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
  const bus = new VirtioBus(devices);
  /** Every running worker, by the name the kernel knows it by. */
  const workers = new Map<number, { worker: WorkerEndpoint; stop_listening: () => void }>();
  let next_worker = 0;
  const lock_prefix = `lowland-${crypto.randomUUID()}-`;
  let failure: { error: unknown } | undefined;
  let finished: Promise<void> | undefined;

  const closed_promise = Promise.withResolvers<void>();
  // Lifecycle promises on platform objects do not cause unhandled rejections
  // merely because a consumer chooses not to observe them.
  void closed_promise.promise.catch(() => {});

  const boot_console_write = (message: ArrayBuffer) => {
    // Boot output is diagnostic and synchronous from the kernel's point of
    // view. Discard it unless a plugin attached a reader before boot.
    if (!boot_console_closed && boot_console.locked) {
      boot_console_controller.enqueue(new Uint8Array(message));
    }
  };
  const finish = () => {
    return (finished ??= (async () => {
      try {
        await bus.close();
      } catch (error) {
        failure ??= { error };
      }
      try {
        await Promise.all(
          Array.from(workers.values(), async ({ worker, stop_listening }) => {
            stop_listening();
            await worker.terminate();
          }),
        );
      } catch (error) {
        failure ??= { error };
      }
      boot_console_close();
      if (failure) closed_promise.reject(failure.error);
      else closed_promise.resolve();
    })());
  };
  const fail = (error: unknown) => {
    failure ??= { error };
    return finish();
  };
  const close = () => void finish();

  try {
    bus.validate();
    const { sections, vmlinux, initramfs, minimum_pages } = await load_resources();
    if (options.initcpio) archives.unshift(await options.initcpio);
    const { memory: wasm_memory, maximum_pages } = allocate_shared_memory(
      minimum_pages,
      KERNEL_MEMORY_MAXIMUM_PAGES,
    );

    const devicetree: DeviceTreeNode = {
      "#address-cells": 1,
      "#size-cells": 1,
      chosen: {
        "rng-seed": crypto.getRandomValues(new Uint8Array(64)),
        bootargs: `console=hvc0 ${args.join(" ")}`,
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

    // The kernel asks for a blob's size with no buffer, then for its contents.
    const boot_blob = (blob: Uint8Array) => (buf: number, size: number) => {
      if (size !== 0) new Uint8Array(wasm_memory.buffer, buf >>> 0, size >>> 0).set(blob);
      return blob.byteLength;
    };

    // The imports must exist before instantiation returns the instance they
    // call back into, but they only run once exports.boot() starts the kernel.
    let instance: Instance;
    const trigger_irq = (irq: number) => instance.exports.trigger_irq(irq);

    /** The compiled programs that the kernel wants kept. */
    const modules: Modules = new Map();
    const module_drop = (handle: number) => void modules.delete(handle >>> 0);

    const start_worker = (name: string, init: InitMessage | ForwardedInitMessage) => {
      if (finished) return;
      const id = next_worker++;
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
                  modules:
                    message.modules === "all"
                      ? modules
                      : pick_modules(message.modules, (handle) => modules.get(handle)),
                });
              } catch (error) {
                void fail(error);
              }
              break;
            case "module_put": {
              modules.set(message.handle, message.module);
              // The kernel's struct wasm_publish.
              const publish = new Int32Array(wasm_memory.buffer, message.publish, 2);
              Atomics.store(publish, 1, 1);
              trigger_irq(publish[0]!);
              break;
            }
            case "module_drop":
              module_drop(message.handle);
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
                case MachineTerminationReason.Reboot:
                  void finish();
                  break;
                case MachineTerminationReason.Panic:
                  void fail(new MachinePanicError());
                  break;
                default:
                  void fail(new Error(`unknown machine termination reason: ${message.reason}`));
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
            case "end_worker":
              end_worker(message.worker, message.wait).catch(fail);
              break;
            case "worker_exit": {
              // The worker closes itself after posting this message. Calling
              // terminate() here races that orderly shutdown and leaks the
              // worker's address-space reservations in WebKit.
              workers.delete(id);
              break;
            }
            default:
              unreachable(message);
          }
        },
        error: fail,
      });
      workers.set(id, { worker, stop_listening });
      worker.postMessage(
        { worker: id, lock: lock_prefix + id, init } satisfies StartMessage,
        init.type === "forwarded_init" ? [init.port] : undefined,
      );
    };

    // A kill took the task of a worker that runs user code.
    const end_worker = async (id: number, wait: number) => {
      const doomed = workers.get(id);
      assert(doomed, "no such worker to end");
      // A web worker's messages are lost once it is terminated, so let those
      // it posted before that arrive first.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await platform.end_worker(doomed.worker, lock_prefix + id);
      if (finished) return;
      doomed.stop_listening();
      workers.delete(id);
      const words = new Int32Array(wasm_memory.buffer, wait, 2);
      // The kernel may free the wait once it has a status.
      const irq = words[1]!;
      Atomics.store(words, 0, 1);
      trigger_irq(irq);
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
        module_drop,
        worker_id: unavailable,
        end_worker: unavailable,
        get_user_context: unavailable,
        worker_exit: unavailable,
      }),
      user: {
        compile: unavailable,
        module_held: unavailable,
        space_new: unavailable,
        space_enter: unavailable,
        space_drop: unavailable,
        instantiate: unavailable,
        clear: unavailable,
        module_drop: unavailable,
        exec_handoff: unavailable,
        unwind: unavailable,
        call: unavailable,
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
    instance.exports.boot();

    const machine: Machine = {
      memory: wasm_memory,
      closed: closed_promise.promise,
      close,
      [dispose]: close,
      async [asyncDispose]() {
        close();
        await closed_promise.promise;
      },
    };
    for (const plugin of plugins) await plugin.booted?.(machine);
    return machine;
  } catch (error) {
    await finish();
    throw error;
  }
}
