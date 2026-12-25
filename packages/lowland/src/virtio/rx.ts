// SPDX-License-Identifier: MIT

import type { Virtqueue, VirtqueueChain } from "./queue.ts";

/**
 * Receive buffers the guest has posted, waiting for host data. Host data and
 * guest buffers arrive independently: a kick posts buffers here, and whatever
 * produces the data waits on `ready()` until there is somewhere to put it.
 * That wait is the device's backpressure.
 *
 * @example
 * ```ts
 * const rx = new RxQueue();
 * virtioDevice(({ signal }) => {
 *   signal.addEventListener("abort", () => rx.close());
 *   return { id, queues: 1, kick: (_index, queue, signal) => rx.post(queue, signal) };
 * });
 * ```
 */
export class RxQueue {
  #chains: VirtqueueChain[] = [];
  #waiters: (() => void)[] = [];
  #queue: AbortSignal | undefined;
  #closed = false;

  /**
   * Takes the chains from a receive-queue kick. `signal` is the kick's own:
   * the buffers are dropped when the guest takes the queue back.
   */
  post(queue: Virtqueue, signal: AbortSignal) {
    if (this.#closed || signal.aborted) return;
    if (signal !== this.#queue) {
      this.#queue = signal;
      this.#chains.length = 0;
      signal.addEventListener("abort", () => {
        if (this.#queue === signal) this.#chains.length = 0;
      });
    }
    for (const chain of queue) this.#chains.push(chain);
    if (this.#chains.length > 0) this.#wake();
  }

  /** The number of posted chains. Zero means the device cannot receive. */
  get available() {
    return this.#chains.length;
  }

  /** Whether `close()` has been called. */
  get closed() {
    return this.#closed;
  }

  /** Resolves once a chain is posted, or the queue closes. */
  ready(): Promise<void> {
    if (this.#chains.length > 0 || this.#closed) return Promise.resolve();
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  /**
   * Fills the next posted chain and releases it with the byte count `fill`
   * returns. Returns false, without calling `fill`, when no chain is posted.
   */
  deliver(fill: (chain: VirtqueueChain) => number): boolean {
    const chain = this.#chains.shift();
    if (!chain) return false;
    chain.release(fill(chain));
    return true;
  }

  /** Drops the posted chains and wakes every waiter, permanently. */
  close() {
    this.#closed = true;
    this.#chains.length = 0;
    this.#wake();
  }

  #wake() {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const resolve of waiters) resolve();
  }
}
