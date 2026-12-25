export interface Instance extends WebAssembly.Instance {
    exports: {
        __indirect_function_table: WebAssembly.Table;
        boot(): void;
        trigger_irq(irq: number): void;
        syscall(nr: UserWord, arg0: UserWord, arg1: UserWord, arg2: UserWord, arg3: UserWord, arg4: UserWord, arg5: UserWord): UserWord;
        get_thread_area(): UserWord;
        copy_siginfo(to: UserWord): number;
        clear_siginfo(): void;
    };
}
export interface UserContext {
    module: WebAssembly.Module;
    memory: WebAssembly.Memory;
    maximum_pages: number;
}
/**
 * The address type of a user memory. Pointers, longs and syscall argument
 * slots cross the user ABI at this width.
 */
export type UserWidth = "i32" | "i64";
/**
 * A pointer or long crossing the user ABI: a number where the user width is
 * i32, and a bigint where it is i64.
 */
export type UserWord = number | bigint;
/** Converts a user word, such as a function table index, to a number. */
export declare function user_word_number(word: UserWord): number;
/**
 * Whether every import can be supplied when a userspace module of the given
 * width is instantiated. Linking checks the functions the kernel exports, but
 * would accept any signature for one written in JavaScript.
 */
export declare function user_module_imports_supported(module: WebAssembly.Module, bytes: Uint8Array, width: UserWidth): boolean;
/**
 * Allocates a shared memory, halving the maximum whenever the engine refuses
 * to reserve that much address space, degrading as far as the initial size.
 */
export declare function allocate_shared_memory(initial_pages: number, preferred_maximum_pages: number): {
    memory: WebAssembly.Memory;
    maximum_pages: number;
};
export declare function memory_bytes(memory: WebAssembly.Memory, address: number, length?: number): Uint8Array<ArrayBufferLike> | null;
/** Values for the kernel.spawn_worker guest/host ABI. */
export declare const UserMemory: {
    /** A kernel thread, with no user context. */
    readonly None: 0;
    /** A CLONE_VM thread, sharing the spawning worker's user context. */
    readonly Share: 1;
    /** A fork, snapshotting the spawning worker's user context. */
    readonly Copy: 2;
    /** The spawning worker's successor, running the image it is execing. */
    readonly Exec: 3;
};
/** Values for the kernel.spawn_worker guest/host ABI. */
export type UserMemory = (typeof UserMemory)[keyof typeof UserMemory];
/** Values for the kernel.terminate_machine guest/host ABI. */
export declare const MachineTerminationReason: {
    readonly Clean: 0;
    readonly Panic: 1;
    readonly Reboot: 2;
};
/** Values for the kernel.terminate_machine guest/host ABI. */
export type MachineTerminationReason = (typeof MachineTerminationReason)[keyof typeof MachineTerminationReason];
export interface Imports {
    env: {
        memory: WebAssembly.Memory;
    };
    boot: {
        get_devicetree(buf: number, size: number): number;
        get_initramfs(buf: number, size: number): number;
        get_initrd(buf: number, size: number): number;
    };
    kernel: {
        breakpoint(): void;
        halt_worker(): void;
        /** Reports that the whole machine ended, rather than only this worker. */
        terminate_machine(reason: MachineTerminationReason): void;
        boot_console_write(msg: number, len: number): void;
        boot_console_close(): void;
        return_address(_level: number): number;
        /** Unix time in nanoseconds, monotonically advancing during this session. */
        get_now_nsec(): bigint;
        get_stacktrace(buf: number, size: number): void;
        spawn_worker(fn: number, arg: number, comm: number, comm_len: number, user_memory: number, 
        /** A struct wasm_spawn_wait for COPY and EXEC, else 0. */
        wait: number): number;
        run_on_main(fn: number, arg: number): void;
    };
    user: {
        compile_begin(size: number): number;
        compile_write(buf: number, offset: number, size: number): number;
        compile_end(maximum_memory_pages: number): number;
        compile_abort(): void;
        /**
         * Starts the successor spawned for the compiled image, then ends this
         * worker without returning.
         */
        exec_handoff(): void;
        /**
         * For an exec in place: allocates and instantiates the compiled image in
         * this worker, then replaces this worker's image with it.
         */
        exec_prepare(): number;
        exec_instantiate(): void;
        /** Abandons the user stack after an exec in place replaced the instance. */
        unwind(): never;
        /** Returns 1 when unwind() ended the call, so the kernel enters the new image. */
        call(): number;
        switch_entry(fn: UserWord, arg: UserWord): void;
        /** Returns WASM_HANDLER_ESCAPED if the handler left through an exception. */
        call_signal_handler(fn: UserWord, sig: number): number;
        /**
         * Returns WASM_HANDLER_ESCAPED if the handler left through an exception,
         * and otherwise the result of its siginfo copy.
         */
        call_siginfo_handler(trampoline: UserWord, fn: UserWord, sig: number): number;
        /** Throws the exception a signal handler escaped with. */
        rethrow(): never;
        read(to: number, from: number, n: number): number;
        write(to: number, from: number, n: number): number;
        write_zeroes(to: number, n: number): number;
        futex_atomic_op(oldval: number, uaddr: number, op: number, oparg: number): number;
        futex_atomic_cmpxchg(oldval: number, uaddr: number, expected: number, replacement: number): number;
    };
    virtio: {
        set_features(dev: number, features: bigint): void;
        setup(dev: number, config_irq: number, config_addr: number, config_len: number): void;
        /** `done` is a guest word set to 1 once the device has finished with guest memory. */
        reset(dev: number, done: number): void;
        /** `done` is set to 1 once the device has seen the driver's config write. */
        config_written(dev: number, done: number): void;
        enable_vring(dev: number, vq: number, size: number, desc_addr: number, irq: number): void;
        disable_vring(dev: number, vq: number): void;
        notify(dev: number, vq: number): void;
    };
}
export declare function create_halt_error(label: string): WebAssembly.RuntimeError;
export declare const HALT_KERNEL: WebAssembly.RuntimeError;
export declare function uncatchable(error: unknown): WebAssembly.RuntimeError;
export declare function kernel_imports({ memory, spawn_worker, boot_console_write, boot_console_close, terminate_machine, run_on_main, get_user_context, worker_exit, }: {
    memory: WebAssembly.Memory;
    spawn_worker: (fn: number, arg: number, name: string, user_memory: UserMemory, user: UserContext | null, 
    /** Where a COPY clone or exec successor reports its result. */
    spawn_wait: number | null) => number;
    boot_console_write: (message: ArrayBuffer) => void;
    boot_console_close: () => void;
    terminate_machine: (reason: MachineTerminationReason) => void;
    run_on_main: (fn: number, arg: number) => void;
    get_user_context: () => UserContext | null;
    /** Ends this worker, whose kernel thread halted. */
    worker_exit: () => void;
}): Imports["kernel"];
