// SPDX-License-Identifier: MIT
/// <reference lib="esnext.disposable" preserve="true" />
import { generate_devicetree } from "./devicetree.js";
import { EXEC_IMAGE_IRQ, EXEC_IMAGE_PUBLISHED, EXEC_IMAGE_WORDS, exec_cache_args, ExecModules, register_exec_modules, } from "./exec-cache.js";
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
async function read_resources(url) {
    const { bytes, module: vmlinux } = await platform.load_wasm(url);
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
function load_resources(kernel) {
    if (kernel)
        return read_resources(kernel);
    return (resources ??= read_resources(new URL("../../../lib-495-locks/assets/vmlinux.wasm", import.meta.url)).catch((error) => {
        resources = undefined;
        throw error;
    }));
}
const PAGE_SIZE = 0x10000;
/** The kernel's CONFIG_NR_CPUS. The worker pool starts more than one worker per CPU. */
const MAX_CPUS = 64;
/*
 * Workers whose threads ended return to the idle pool, which they may grow
 * to this many times its size: the pool refills as soon as a spawn takes a
 * worker, before that worker's thread ends.
 */
const REUSE_LIMIT = 2;
// Leave the final wasm32 page out so the physical-memory size fits in u32.
const KERNEL_MEMORY_MAXIMUM_PAGES = 16384;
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
    const { cpus, signal, runtime } = options;
    const workers = new Set();
    const exited = Promise.withResolvers();
    const interrupt = Promise.withResolvers();
    let result;
    let exec_modules;
    let writer;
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
        exec_modules?.clear();
        const terminated = Promise.allSettled(Array.from(workers, async (worker) => worker.terminate()));
        workers.clear();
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
        if (!current())
            return;
        const pages = kernel_initial_pages(memory_type);
        const allocated = allocate_shared_memory(pages, KERNEL_MEMORY_MAXIMUM_PAGES);
        const { maximum_pages } = allocated;
        const memory = allocated.memory;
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
        // Started workers waiting for a thread, newest last. Each makes its
        // kernel instance while it waits, or kept the one of its last thread.
        const idle = [];
        // What each reused worker holds, idle or not: see worker_idle below.
        const holding = new Map();
        // Whether the reused workers hold no more than the limit, with or
        // without their spares. Workers share memories, as the children of a
        // shell borrow its memory, and each counts once.
        const within_limit = (spares) => {
            const sizes = new Map();
            for (const { memories, spare } of holding.values()) {
                for (const [id, bytes] of memories) {
                    if (spares || id !== spare)
                        sizes.set(id, Math.max(bytes, sizes.get(id) ?? 0));
                }
            }
            let bytes = 0;
            for (const size of sizes.values())
                bytes += size;
            const limit = platform.held_memory_limit;
            return sizes.size <= limit.memories && bytes <= limit.bytes;
        };
        // The handles of the exec cache images each worker holds. A worker gets
        // the images with its thread, so that a cache hit can run in place, but
        // cloning a Module into a worker costs a few µs: send each one once,
        // and most of them to a pooled worker before its thread.
        const held = new WeakMap();
        const create_worker = (name) => {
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
                                    ...(message.exec_cached !== undefined
                                        ? { exec_module: cache.take(message.exec_cached) }
                                        : {}),
                                    exec_modules: [],
                                    exec_handles: [],
                                    exec_in_place: message.exec_in_place,
                                });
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
                                booted_instance.exports.__indirect_function_table.get(message.fn >>> 0)(message.arg);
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
                                        if (within_limit(true))
                                            break;
                                        const { memories, spare } = holding.get(other) ?? {};
                                        if (!memories || spare == null)
                                            continue;
                                        other.post({ type: "drop_spare" });
                                        holding.set(other, {
                                            memories: memories.filter(([id]) => id !== spare),
                                            spare: null,
                                        });
                                    }
                                }
                                else {
                                    holding.delete(worker);
                                    worker.post({ type: "quit" });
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
            return worker;
        };
        // Starts workers for the pool off the critical path: a spawn takes one
        // that has already started, or starts its own if none is left.
        // The workers the page has sent the kernel, which their threads run.
        const has_machine = new WeakSet();
        let refilling = false;
        const refill = () => {
            refilling = false;
            while (current() && idle.length < pool_size) {
                const worker = create_worker("lowland");
                const exec_modules = cache.entries();
                held.set(worker, new Set(exec_modules.map(([handle]) => handle)));
                worker.post({ type: "prewarm", vmlinux, memory, exec_modules });
                has_machine.add(worker);
                idle.push(worker);
            }
        };
        const start_worker = (name, init) => {
            if (!current())
                return;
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
                setTimeout(() => {
                    try {
                        refill();
                    }
                    catch (error) {
                        fail(error);
                    }
                }, 0);
            }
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
        // The kernel's first threads can take these as they boot.
        refill();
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
        register_exec_modules(machine, () => cache.size);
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
