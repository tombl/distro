// SPDX-License-Identifier: MIT
import { generate_devicetree } from "./devicetree.js";
import { platform } from "../platform.js";
import { machinePlugin, } from "./plugin.js";
import { assert, unreachable } from "../assert.js";
import { read_wasm_memories } from "./wasm_binary.js";
import { VirtioBus } from "./bus.js";
import { allocate_shared_memory, kernel_imports, MachineTerminationReason, UserMemory, } from "./wasm.js";
export class MachinePanicError extends Error {
    constructor() {
        super("kernel panic");
        this.name = "MachinePanicError";
    }
}
async function read_resources() {
    const { bytes, module: vmlinux } = await platform.read_wasm(new URL("../../vmlinux.wasm", import.meta.url));
    const memory = read_wasm_memories(bytes).imports[0].type;
    const section = (name) => WebAssembly.Module.customSections(vmlinux, name)[0];
    const sections = JSON.parse(new TextDecoder().decode(section(".linux.sections")));
    const initramfs = new Uint8Array(section(".linux.initramfs"));
    return {
        vmlinux,
        memory,
        sections,
        initramfs,
    };
}
let resources;
const load_resources = () => (resources ??= read_resources());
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
export async function bootMachine(options) {
    let boot_console_controller;
    let boot_console_closed = false;
    const boot_console = new ReadableStream({
        start(controller) {
            boot_console_controller = controller;
        },
        cancel() {
            boot_console_closed = true;
        },
    });
    // Closing is skipped once a reader cancelled the stream, which would throw.
    const boot_console_close = () => {
        if (boot_console_closed)
            return;
        boot_console_closed = true;
        boot_console_controller.close();
    };
    const args = [...(options.args ?? [])];
    const devices = [];
    const plugins = [];
    // One object for the whole machine, so that plugins can recognise it.
    const setup = {
        bootConsole: boot_console,
        args: { add: (...next) => void args.push(...next) },
        devices: { add: (...next) => void devices.push(...next) },
    };
    try {
        for (const input of options.plugins ?? []) {
            const plugin = machinePlugin in input ? input[machinePlugin]() : input;
            plugins.push(plugin);
            await plugin.configure(setup);
        }
    }
    catch (error) {
        await new VirtioBus(devices).close().catch(() => { });
        // Close the stream so a bootConsole() pipe ends and releases its output.
        boot_console_close();
        throw error;
    }
    const bus = new VirtioBus(devices);
    /** How to end each running worker. */
    const workers = new Set();
    let failure;
    let finished;
    const closed_promise = Promise.withResolvers();
    // Lifecycle promises on platform objects do not cause unhandled rejections
    // merely because a consumer chooses not to observe them.
    void closed_promise.promise.catch(() => { });
    const boot_console_write = (message) => {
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
            }
            catch (error) {
                failure ??= { error };
            }
            try {
                await Promise.all(Array.from(workers, (terminate) => terminate()));
            }
            catch (error) {
                failure ??= { error };
            }
            boot_console_close();
            if (failure)
                closed_promise.reject(failure.error);
            else
                closed_promise.resolve();
        })());
    };
    const fail = (error) => {
        failure ??= { error };
        return finish();
    };
    const close = () => void finish();
    try {
        const { sections, vmlinux, initramfs, memory: memory_type } = await load_resources();
        const initcpio = options.initcpio ? await options.initcpio : undefined;
        const { memory: wasm_memory, maximum_pages } = allocate_shared_memory(Number(memory_type.minimum), KERNEL_MEMORY_MAXIMUM_PAGES);
        const devicetree = {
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
        devicetree.chosen.sections = sections;
        // The kernel asks for a blob's size with no buffer, then for its contents.
        const boot_blob = (blob) => (buf, size) => {
            if (size !== 0)
                new Uint8Array(wasm_memory.buffer, buf >>> 0, size >>> 0).set(blob);
            return blob.byteLength;
        };
        // The imports must exist before instantiation returns the instance they
        // call back into, but they only run once exports.boot() starts the kernel.
        let instance;
        const trigger_irq = (irq) => instance.exports.trigger_irq(irq);
        const start_worker = (name, init) => {
            if (finished)
                return;
            const worker = platform.spawn_worker(name);
            const stop_listening = platform.listen(worker, {
                message(raw) {
                    const message = raw;
                    switch (message.type) {
                        case "spawn_worker":
                            try {
                                start_worker(message.name, {
                                    type: "forwarded_init",
                                    port: message.port,
                                });
                            }
                            catch (error) {
                                void fail(error);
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
                            instance.exports.__indirect_function_table.get(message.fn >>> 0)(message.arg);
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
        const spawn_worker = (fn, arg, name, user_memory, user) => {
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
                get_initrd: boot_blob(initcpio
                    ? new Uint8Array(initcpio.buffer, initcpio.byteOffset, initcpio.byteLength)
                    : new Uint8Array()),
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
                futex_atomic_op: unavailable,
                futex_atomic_cmpxchg: unavailable,
            },
            virtio: bus.attach({
                memory: wasm_memory,
                on_error: fail,
                trigger_irq,
            }),
        };
        instance = (await WebAssembly.instantiate(vmlinux, imports));
        instance.exports.boot();
        const machine = {
            memory: wasm_memory,
            closed: closed_promise.promise,
            close,
            [Symbol.dispose]: close,
            async [Symbol.asyncDispose]() {
                close();
                await closed_promise.promise;
            },
        };
        for (const plugin of plugins)
            await plugin.booted?.(machine);
        return machine;
    }
    catch (error) {
        await finish();
        throw error;
    }
}
