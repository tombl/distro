import { type Virtqueue, type VirtqueueCompletion } from "./queue.ts";
/** One attachment of a device to a machine's virtio bus. */
export interface ConnectedVirtioDevice {
    set_features(features: bigint): void;
    setup(config_irq: number, config_address: number, config_length: number): void;
    enable_queue(vq: number, size: number, descriptor_address: number, irq: number): void;
    disable_queue(vq: number): void;
    notify(vq: number): void;
    /** The driver wrote to the config space. Absent if the device ignores that. */
    config_written?(): void;
    /** Settles once the device has finished with the guest memory it was given. */
    reset(): Promise<void>;
}
export interface VirtioConnectionContext {
    memory: WebAssembly.Memory;
    trigger_irq(irq: number): void;
    on_error(error: unknown): void;
    publish_completion?(vq: number, irq: number, completion: VirtqueueCompletion): void;
    queue_is_current?(vq: number): boolean;
    config_target?(length: number): Uint8Array;
    publish_config?(irq: number, config: Uint8Array, interrupt: boolean): void;
}
/**
 * What the bus needs from a device. `VirtioDevice` implements it for devices
 * on this thread; `workerDevice` implements it for a device in a worker.
 */
export interface BusDevice {
    readonly id: number;
    /** Every offered feature, including the transport's. */
    readonly features: bigint;
    readonly config: Uint8Array;
    readonly queues: number;
    readonly closed: Promise<void>;
    attach(context: VirtioConnectionContext): ConnectedVirtioDevice;
    /** Idempotently stops the device and releases its backend. */
    shutdown(): Promise<void>;
}
export interface VirtioDeviceOptions {
    /** The virtio device ID, such as 1 for net or 3 for console. */
    id: number;
    queues: number;
    /** Device-specific feature bits. The transport's are added automatically. */
    features?: bigint;
    /** The device's configuration space, at most 256 bytes. */
    config?: Uint8Array;
    /**
     * Present descriptors as views of guest memory instead of copies. A guest
     * reset then waits for the device's kicks and spawned work in flight, so
     * that work must stop touching its views when it settles.
     */
    views?: boolean;
}
/** The base of every device implemented on this side of the bus. */
export declare abstract class VirtioDevice implements BusDevice {
    #private;
    readonly id: number;
    readonly features: bigint;
    /** Mutate in place, then call `update_config()`. Its size is fixed. */
    readonly config: Uint8Array;
    readonly queues: number;
    readonly closed: Promise<void>;
    constructor({ id, queues, features, config, views, }: VirtioDeviceOptions);
    /**
     * Called when the guest notifies `vq`, once per kick, and settled before
     * the next kick on that queue is delivered: kicks that arrive meanwhile are
     * coalesced into one follow-up call. A kick must therefore never await
     * guest activity - more chains, or another kick - because kicks only reach
     * a settled handler. Host data that waits for guest buffers belongs in an
     * `RxQueue`. Awaiting host I/O is fine. Errors are reported to the machine.
     */
    protected abstract kick(vq: number, queue: Virtqueue): void | PromiseLike<void>;
    /**
     * The driver wrote to its config space, which `config` now holds. Changes
     * made to `config` here are what the driver reads next.
     */
    protected config_written(): void;
    /** The guest reset the device: drop guest-owned state, keep host state. */
    protected reset(): void;
    /** Synchronously starts whatever cancellation in-flight kicks need to settle. */
    protected stop(): void;
    /** Releases the backend, after in-flight kicks have settled. Called once. */
    protected close(): void | PromiseLike<void>;
    /** Whether the device has started shutting down. */
    protected get stopped(): boolean;
    /** Publishes `config` to the guest and raises a config-change interrupt. */
    protected update_config(): void;
    /**
     * Runs work that outlives its kick, such as a request processed
     * concurrently with later ones. Shutdown waits for it before `close()`, and
     * a failure is reported to the machine like a failed kick.
     */
    protected spawn(work: Promise<void>): void;
    shutdown(): Promise<void>;
    attach(context: VirtioConnectionContext): ConnectedVirtioDevice;
}
