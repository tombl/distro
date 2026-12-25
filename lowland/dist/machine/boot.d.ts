import { type MachinePluginInput } from "./plugin.ts";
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
export declare class MachinePanicError extends Error {
    constructor();
}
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
export declare function bootMachine(options: BootMachineOptions): Promise<Machine>;
export {};
