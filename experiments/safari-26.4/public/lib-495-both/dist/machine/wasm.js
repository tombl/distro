// SPDX-License-Identifier: MIT
import { collection_polls } from "./collection.js";
import { platform } from "./platform.js";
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
 * width is instantiated. A binary built for another ABI fails here, so exec
 * reports ENOEXEC rather than failing to link after the point of no return.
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
export function allocate_shared_memory(initial_pages, preferred_maximum_pages, allocate = (descriptor) => new WebAssembly.Memory(descriptor)) {
    let maximum_pages = preferred_maximum_pages;
    for (;;) {
        try {
            return {
                memory: allocate({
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
        const buffer = memory.buffer;
        const view_length = length ?? buffer.byteLength - address;
        if (!Number.isSafeInteger(address) ||
            !Number.isSafeInteger(view_length) ||
            address < 0 ||
            view_length < 0 ||
            view_length > buffer.byteLength ||
            address > buffer.byteLength - view_length) {
            return null;
        }
        return new Uint8Array(buffer, address, view_length);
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
const halt_trap = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from([
    // (module (func (export "trap") unreachable))
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00, 0x03,
    0x02, 0x01, 0x00, 0x07, 0x08, 0x01, 0x04, 0x74, 0x72, 0x61, 0x70, 0x00, 0x00, 0x0a, 0x05,
    0x01, 0x03, 0x00, 0x00, 0x0b,
]))).exports.trap;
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
// Fixed for the life of the realm. The kernel reads the clock often, for
// scheduler accounting and timer deadlines, and reading the property costs a
// call into the engine each time.
const time_origin = performance.timeOrigin;
/** How long this worker may sleep: see next_wait_ms. */
export const worker_waits = () => platform.sleep_stops_collector ? collection_polls(() => performance.now()) : () => -1;
export function kernel_imports({ is_worker, memory, spawn_worker, boot_console_write, boot_console_close, terminate_machine, run_on_main, get_user_context, halt_worker, exec_cache_drop, }) {
    return {
        breakpoint: () => {
            debugger;
        },
        halt_worker: () => {
            if (!is_worker)
                throw new Error("Halt called in main thread");
            halt_worker();
            throw HALT_KERNEL;
        },
        terminate_machine: (reason) => {
            if (!is_worker) {
                throw new Error("Machine termination called in main thread");
            }
            terminate_machine(reason);
            throw HALT_KERNEL;
        },
        boot_console_write: (msg, len) => {
            const address = msg >>> 0;
            const length = len >>> 0;
            boot_console_write(new Uint8Array(memory.buffer, address, length).slice().buffer);
        },
        boot_console_close,
        exec_cache_drop: (handle) => exec_cache_drop(handle >>> 0),
        return_address: (_level) => {
            return 0;
        },
        get_now_usec: () => {
            /*
              `performance.now()` has 5μs precision in the browser.
              In server runtimes it has full nanosecond precision, but this code
              rounds to the same 5μs precision.
            */
            return Math.round((performance.now() + time_origin) * 200) * 5;
        },
        next_wait_ms: worker_waits(),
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
