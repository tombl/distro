// SPDX-License-Identifier: MIT
import { platform } from "../platform.js";
import trap from "./trap.wat.js";
import { read_wasm_function_imports } from "./wasm_binary.js";
const supported_user_module_imports = new Set([
    "env\0memory\0memory",
    "linux\0syscall\0function",
    "linux\0get_thread_area\0function",
    "linux\0copy_siginfo\0function",
]);
/** Converts a user word, such as a function table index, to a number. */
export function user_word_number(word) {
    return typeof word === "bigint" ? Number(word) : word >>> 0;
}
// The signature of each kernel function a user module may import. A 64-bit
// syscall argument spans two slots where the width is i32; the kernel's
// asm/syscall_wrapper.h reassembles it.
function user_module_function_types(width) {
    return new Map([
        ["linux\0syscall", `${Array(7).fill(width).join(",")}->${width}`],
        ["linux\0get_thread_area", `->${width}`],
        ["linux\0copy_siginfo", `${width}->i32`],
    ]);
}
/**
 * Whether every import can be supplied when a userspace module of the given
 * width is instantiated. Linking checks the functions the kernel exports, but
 * would accept any signature for one written in JavaScript.
 */
export function user_module_imports_supported(module, bytes, width) {
    const function_types = user_module_function_types(width);
    return (WebAssembly.Module.imports(module).every(({ module, name, kind }) => supported_user_module_imports.has(`${module}\0${name}\0${kind}`)) &&
        read_wasm_function_imports(bytes).every(({ module, name, type }) => function_types.get(`${module}\0${name}`) === type));
}
/**
 * Allocates a shared memory, halving the maximum whenever the engine refuses
 * to reserve that much address space, degrading as far as the initial size.
 */
export function allocate_shared_memory(initial_pages, preferred_maximum_pages) {
    let maximum_pages = preferred_maximum_pages;
    for (;;) {
        try {
            return {
                memory: new WebAssembly.Memory({
                    initial: initial_pages,
                    maximum: maximum_pages,
                    shared: true,
                }),
                maximum_pages,
            };
        }
        catch (error) {
            const smaller_maximum = Math.max(initial_pages, Math.floor(maximum_pages / 2));
            if (!(error instanceof RangeError) || smaller_maximum >= maximum_pages) {
                throw error;
            }
            maximum_pages = smaller_maximum;
        }
    }
}
/*
 * Read memory.buffer immediately before constructing a view so growth in
 * another worker is visible. Turn invalid bounds and host exceptions into an
 * ordinary failure result for kernel copy helpers.
 *
 * Omitting length returns the remainder of the current memory. Fork uses this
 * to derive the child's initial page count and bytes from the same view.
 */
export function memory_bytes(memory, address, length) {
    try {
        return new Uint8Array(memory.buffer, address, length);
    }
    catch {
        return null;
    }
}
/** Values for the kernel.spawn_worker guest/host ABI. */
export const UserMemory = {
    /** A kernel thread, with no user context. */
    None: 0,
    /** A CLONE_VM thread, sharing the spawning worker's user context. */
    Share: 1,
    /** A fork, snapshotting the spawning worker's user context. */
    Copy: 2,
    /** The spawning worker's successor, running the image it is execing. */
    Exec: 3,
};
/** Values for the kernel.terminate_machine guest/host ABI. */
export const MachineTerminationReason = {
    Clean: 0,
    Panic: 1,
    Reboot: 2,
};
// A JS value thrown through a guest built with wasm exception handling can be
// caught by C++ catch (...) or a cleanup pad. A real wasm trap retains its
// uncatchable status when rethrown from a host import.
const halt_trap = new WebAssembly.Instance(new WebAssembly.Module(trap)).exports.trap;
export function create_halt_error(label) {
    try {
        halt_trap();
    }
    catch (error) {
        const trap = error;
        trap.message = label;
        return trap;
    }
    throw new Error("halt trap returned");
}
export const HALT_KERNEL = create_halt_error("halt kernel");
// Host failures raised while guest frames are on the stack must not resume the
// guest either: rethrow them as traps, keeping the original as the cause.
export function uncatchable(error) {
    const trap = create_halt_error(error instanceof Error ? error.message : String(error));
    trap.cause = error;
    return trap;
}
// The kernel reads the clock on every system call, and looking these up each
// time costs more than reading it.
const clock = performance;
const time_origin = performance.timeOrigin;
export function kernel_imports({ memory, spawn_worker, boot_console_write, boot_console_close, terminate_machine, run_on_main, get_user_context, worker_exit, }) {
    return {
        breakpoint: () => {
            debugger;
        },
        halt_worker: () => {
            worker_exit();
            throw HALT_KERNEL;
        },
        terminate_machine: (reason) => {
            terminate_machine(reason);
            throw HALT_KERNEL;
        },
        boot_console_write: (msg, len) => {
            const address = msg >>> 0;
            const length = len >>> 0;
            boot_console_write(new Uint8Array(memory.buffer, address, length).slice().buffer);
        },
        boot_console_close,
        return_address: (_level) => {
            return 0;
        },
        get_now_nsec: () => {
            /*
              The more straightforward way to do this is
              `BigInt(Math.round(performance.now() * 1_000_000))`.
              Below is semantically identical but has less floating point
              inaccuracy.
              `performance.now()` has 5μs precision in the browser.
              In server runtimes it has full nanosecond precision, but this code
              rounds to the same 5μs precision.
      
              WebKit works out the origin from the wall clock on each read. That
              keeps the time right after the computer slept, which stops now().
            */
            const origin = platform.time_origin_moves ? clock.timeOrigin : time_origin;
            return BigInt(Math.round((clock.now() + origin) * 200)) * 5000n;
        },
        get_stacktrace: (buf, size) => {
            const address = buf >>> 0;
            const capacity = size >>> 0;
            // 5 lines: strip Error, strip 4 common lines of stack
            const trace = new TextEncoder().encode(new Error().stack?.split("\n").slice(5).join("\n"));
            if (trace.byteLength > capacity && capacity >= 3) {
                /// 46 = "."
                trace[capacity - 1] = 46;
                trace[capacity - 2] = 46;
                trace[capacity - 3] = 46;
            }
            new Uint8Array(memory.buffer).set(trace.subarray(0, capacity), address);
        },
        spawn_worker: (fn, arg, comm, comm_len, user_memory, wait) => {
            const comm_address = comm >>> 0;
            const comm_length = comm_len >>> 0;
            const name = new TextDecoder().decode(new Uint8Array(memory.buffer, comm_address, comm_length).slice());
            switch (user_memory) {
                case UserMemory.None:
                    return spawn_worker(fn, arg, name, user_memory, null, null);
                case UserMemory.Exec:
                    if (!wait)
                        return -22; // invalid argument
                    return spawn_worker(fn, arg, name, user_memory, null, wait >>> 0);
                case UserMemory.Share:
                case UserMemory.Copy: {
                    const context = get_user_context();
                    if (!context)
                        return -22; // invalid argument
                    if (user_memory === UserMemory.Share) {
                        return spawn_worker(fn, arg, name, user_memory, context, null);
                    }
                    if (!wait)
                        return -22; // invalid argument
                    return spawn_worker(fn, arg, name, user_memory, context, wait >>> 0);
                }
                default:
                    return -22; // invalid argument
            }
        },
        run_on_main,
    };
}
