import type { Virtqueue, VirtqueueChain } from "./queue.ts";
/**
 * Receive buffers the guest has posted, waiting for host data. Host data and
 * guest buffers arrive independently; a kick posts buffers here, and host
 * producers wait on `ready()` until there is somewhere to put their data. That
 * wait is the device's backpressure signal.
 */
export declare class RxQueue {
    #private;
    /** Takes the chains from a receive-queue kick. */
    post(queue: Virtqueue): void;
    /** The number of posted chains. Zero means the device cannot receive. */
    get available(): number;
    /** Resolves once a chain is posted, or the queue closes. */
    ready(): Promise<void>;
    /**
     * Fills the next posted chain and releases it with the byte count `fill`
     * returns. Returns false, without calling `fill`, when no chain is posted.
     */
    deliver(fill: (chain: VirtqueueChain) => number): boolean;
    /** Drops the posted chains, which belong to the guest's old queue. */
    reset(): void;
    /** Drops the posted chains and wakes every waiter, permanently. */
    close(): void;
}
