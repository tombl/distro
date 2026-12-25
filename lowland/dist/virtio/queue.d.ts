export declare const TransportFeatures: {
    readonly VERSION_1: bigint;
    readonly RING_PACKED: bigint;
    readonly INDIRECT_DESC: bigint;
};
interface Descriptor {
    addr: bigint;
    len: number;
    id: number;
    flags: number;
}
/** One descriptor's view into the machine's memory. */
export interface VirtqueueBuffer {
    /**
     * The descriptor's bytes: a private copy. A writable copy starts zeroed,
     * not with the guest's contents, and release writes back only the bytes it
     * reports as written. On a queue created with views it is guest memory
     * itself, which the device must stop touching once it releases the chain.
     */
    readonly array: Uint8Array;
    /** Whether the guest driver allows the device to write to this buffer. */
    readonly writable: boolean;
}
/** A chain of descriptors making up one request. */
export interface VirtqueueChain extends Iterable<VirtqueueBuffer> {
    /** Completes the chain, reporting how many bytes the device wrote. */
    release(written: number): void;
}
/**
 * A virtqueue, as seen by a device handler: iterate it to take the chains
 * the guest queued for this kick. Each kick needs a fresh iteration - an
 * iterator is single-shot and stays exhausted once the ring is empty, so
 * never hold one across an `await`.
 */
export interface Virtqueue extends Iterable<VirtqueueChain> {
}
declare class Chain implements VirtqueueChain {
    #private;
    constructor(memory: WebAssembly.Memory, desc: Descriptor[], views: boolean, release: (written: number, outputs: VirtqueueOutput[]) => void);
    release(written: number): void;
    [Symbol.iterator](): Generator<VirtqueueBuffer, void, unknown>;
}
export interface VirtqueueOutput {
    address: number;
    data: Uint8Array;
}
export interface VirtqueueCompletion {
    descriptor_address: number;
    id: number;
    written: number;
    flags: number;
    outputs: VirtqueueOutput[];
}
export declare function publish_virtqueue_completion(memory: WebAssembly.Memory, completion: VirtqueueCompletion): void;
export declare class PackedVirtqueue implements Virtqueue {
    #private;
    constructor(memory: WebAssembly.Memory, size: number, desc_addr: number, publish: (completion: VirtqueueCompletion) => void, is_current: () => boolean, views: boolean);
    [Symbol.iterator](): Generator<Chain, void, unknown>;
}
export {};
