// SPDX-License-Identifier: MIT
/// <reference lib="esnext.disposable" preserve="true" />
import { generate_devicetree } from "./devicetree.js";
import { platform } from "./platform.js";
import { spawner } from "./spawn.js";
import { boot_inputs } from "./config.js";
import { assert, unreachable } from "../internal/assert.js";
import { read_wasm_memories } from "./wasm_binary.js";
import { VirtioBus } from "./bus.js";
import { allocate_shared_memory, kernel_imports, MachineTerminationReason, UserMemory, } from "./wasm.js";
import { asyncDispose } from "../internal/disposal.js";
export { RxQueue, serveDevice, serveDeviceError, virtioDevice, workerDevice, } from "../virtio/index.js";
export { SystemError } from "../internal/error.js";
export class MachinePanicError extends Error {
    constructor() {
        super("kernel panic");
        this.name = "MachinePanicError";
    }
}
async function read_resources() {
    const { bytes, module: vmlinux } = await platform.load_wasm(new URL("../../../lib/vmlinux.wasm", import.meta.url));
    const memories = read_wasm_memories(bytes);
    assert(memories.imports.length === 1 && memories.definitions.length === 0, "Kernel must define exactly one imported memory");
    const memory = memories.imports[0];
    assert(memory.module === "env" && memory.name === "memory", "Kernel memory must be imported as env.memory");
    assert(memory.type.address === "i32" && memory.type.shared, "Kernel memory must be a shared memory32");
    const custom_section = (name) => {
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
let resources;
function load_resources() {
    // A failed load must not poison later machines.
    return (resources ??= read_resources().catch((error) => {
        resources = undefined;
        throw error;
    }));
}
const PAGE_SIZE = 0x10000;
/** The kernel's CONFIG_NR_CPUS. */
const MAX_CPUS = 64;
// Leave the final wasm32 page out so the physical-memory size fits in u32.
const KERNEL_MEMORY_MAXIMUM_PAGES = 0xffff;
function kernel_initial_pages(memory) {
    const maximum = BigInt(KERNEL_MEMORY_MAXIMUM_PAGES);
    assert(memory.minimum <= maximum && memory.maximum !== undefined && memory.maximum >= maximum, "Kernel memory limits are incompatible with a 4 GiB - 64 KiB memory");
    return Number(memory.minimum);
}
/**
 * The kernel pulls each boot blob with the device tree's convention: called
 * with (0, 0) it asks for the size, then it copies into a buffer it allocated.
 */
function boot_blob(memory, blob, name) {
    return (buf, size) => {
        const address = buf >>> 0;
        const capacity = size >>> 0;
        if (address === 0 && capacity === 0)
            return blob.byteLength;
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
export async function bootMachine(options) {
    const bus = new VirtioBus(options.devices ?? []);
    const { cpus, signal } = options;
    const workers = new Set();
    const exited = Promise.withResolvers();
    const interrupt = Promise.withResolvers();
    let result;
    let writer;
    let kernel_memory;
    const kill = () => end({ reason: "kill" });
    const fail = (error) => end({ reason: "crash", error });
    const current = () => !result;
    function end(outcome) {
        // A caller may still pull the plug while an orderly exit drains devices.
        if (result) {
            if ((result.reason === "poweroff" || result.reason === "reboot") &&
                (outcome.reason === "kill" || outcome.reason === "crash")) {
                result = outcome;
                interrupt.resolve();
            }
            return;
        }
        result = outcome;
        writer?.releaseLock();
        writer = undefined;
        const terminated = Promise.allSettled(Array.from(workers, async (worker) => worker.terminate()));
        workers.clear();
        void terminated.then(() => { if (kernel_memory) wake_all(kernel_memory); kernel_memory = undefined; });
        const closed = bus.close().catch(fail);
        if (outcome.reason === "kill" || outcome.reason === "crash")
            interrupt.resolve();
        void (async () => {
            for (const status of await terminated) {
                if (status.status === "rejected")
                    fail(status.reason);
            }
            await Promise.race([closed, interrupt.promise]);
            signal?.removeEventListener("abort", kill);
            exited.resolve(result);
        })();
    }
    // Early output is diagnostic. Never stall the kernel on a blocked sink.
    const boot_console_write = (message) => {
        void writer?.write(new Uint8Array(message)).catch(() => { });
    };
    const start = async () => {
        const inputs = boot_inputs(options);
        // Observe all contributed promises even when validation fails synchronously.
        void inputs.initramfs.catch(() => { });
        signal?.throwIfAborted();
        bus.validate();
        if (!Number.isSafeInteger(cpus) || cpus < 1 || cpus > MAX_CPUS) {
            throw new TypeError(`cpus must be a whole number from 1 to ${MAX_CPUS}`);
        }
        writer = options.bootConsole?.getWriter();
        const [{ sections, vmlinux, initramfs, memory: memory_type }, initrd] = await Promise.all([
            load_resources(),
            inputs.initramfs,
        ]);
        if (!current())
            return;
        const pages = kernel_initial_pages(memory_type);
        const allocated = allocate_shared_memory(pages, KERNEL_MEMORY_MAXIMUM_PAGES);
        const { maximum_pages } = allocated;
        const memory = allocated.memory;
        kernel_memory = memory;
        assert(memory.buffer.byteLength === pages * PAGE_SIZE);
        const devicetree = {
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
        devicetree.chosen.sections = sections;
        const generated_devicetree = generate_devicetree(devicetree);
        // The imports must exist before instantiation returns the instance they
        // call back into, but they only run once exports.boot() starts the kernel.
        let booted_instance;
        const start_worker = (name, init) => {
            if (!current())
                return;
            const worker = spawner.spawn_worker(name, {
                on_message(raw) {
                    if (!current())
                        return;
                    try {
                        const message = raw;
                        switch (message.type) {
                            case "spawn_worker":
                                start_worker(message.name, {
                                    type: "forwarded_init",
                                    port: message.port,
                                });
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
                                booted_instance.exports.__indirect_function_table.get(message.fn >>> 0)(message.arg);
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
                    }
                    catch (error) {
                        fail(error);
                    }
                },
                on_error(error) {
                    if (current())
                        fail(error);
                },
            });
            workers.add(worker);
            worker.post(init, init.type === "forwarded_init" ? [init.port] : undefined);
        };
        const spawn_worker = (fn, arg, name, user_memory, user) => {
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
                is_worker: false,
                memory,
                spawn_worker,
                boot_console_write,
                boot_console_close() { },
                terminate_machine: unavailable,
                run_on_main: unavailable,
                get_user_context: unavailable,
                quit: unavailable,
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
                memory,
                on_error: fail,
                trigger_irq(irq) {
                    // A device can complete a request after a kill.
                    if (!current())
                        return;
                    assert(booted_instance);
                    try {
                        booted_instance.exports.trigger_irq(irq);
                    }
                    catch (error) {
                        fail(error);
                    }
                },
            }),
        };
        booted_instance = (await WebAssembly.instantiate(vmlinux, imports));
        if (!current())
            return;
        booted_instance.exports.boot();
        const close = async () => {
            kill();
            await exited.promise;
        };
        const machine = {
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
        if (machine)
            return machine;
        const exit = await exited.promise;
        if (exit.reason === "crash")
            throw exit.error;
        throw new Error(`machine ended during boot: ${exit.reason}`);
    }
    catch (error) {
        fail(error);
        await exited.promise;
        throw error;
    }
}

/*
 * WebKit around Safari 26.4 keeps a memory for as long as the page lives if a worker is terminated while
 * it sleeps in an atomic wait on it, and the kernel's CPUs always do. A CPU that is only woken checks what
 * it waits for and sleeps again, before WebKit ends it. Nothing uses the memory of a closed machine any
 * more, so this overwrites it, which leaves nothing to wait for, and then wakes every address.
 */
function wake_all(memory) {
    const source = "onmessage=async({data})=>{await new Promise(r=>setTimeout(r,300));for(let k=0;k<4;k++){const c=new Int32Array(data.buffer);c.fill(-1431655766);for(let i=0;i<c.length;i++)Atomics.notify(c,i);await new Promise(r=>setTimeout(r,50))}postMessage(0)}";
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const worker = new Worker(url);
    worker.onmessage = () => { worker.terminate(); URL.revokeObjectURL(url); };
    worker.postMessage(memory);
}
