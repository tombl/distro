// SPDX-License-Identifier: MIT

import { assert } from "../assert.ts";
import {
  PackedVirtqueue,
  publish_virtqueue_completion,
  TransportFeatures,
  type Virtqueue,
  type VirtqueueCompletion,
} from "./queue.ts";

/** An uncompressed newc archive, or an archive that is still loading. */
export type InitramfsArchive = Uint8Array | PromiseLike<Uint8Array>;

/**
 * What a device brings to one machine. Records can be spread and combined
 * freely, but a transport belongs to a single machine, even across copies.
 */
export interface Device {
  readonly virtio?: VirtioTransport;
  /** Kernel command-line arguments. */
  readonly args?: readonly string[];
  readonly initramfs?: readonly InitramfsArchive[];
}

/** A device that contributes live hardware to the virtio bus. */
export interface VirtioDevice extends Device {
  readonly virtio: VirtioTransport;
}

/** One attachment of a device to a machine's virtio bus. */
export interface ConnectedVirtioDevice {
  set_features(features: bigint): void;
  setup(config_irq: number, config_address: number, config_length: number): void;
  enable_queue(vq: number, size: number, descriptor_address: number, irq: number): void;
  disable_queue(vq: number): void;
  notify(vq: number): void;
  /** Settles once the device has finished with the guest memory it was given. */
  reset(): Promise<void>;
}

export interface VirtioConnectionContext {
  memory: WebAssembly.Memory;
  trigger_irq(irq: number): void;
  on_error(error: unknown): void;
  // Hooks for `serveDevice`, which runs a device in a worker. They replace
  // only publication: queue traversal and the device are unchanged, while the
  // main thread retains the final writes to guest memory. A device attached
  // to the machine directly leaves them unset.
  publish_completion?(vq: number, irq: number, completion: VirtqueueCompletion): void;
  queue_is_current?(vq: number): boolean;
  config_target?(length: number): Uint8Array;
  publish_config?(irq: number, config: Uint8Array, interrupt: boolean): void;
}

/** Live hardware, owned by the caller until handed to a machine or worker. */
export interface VirtioTransport {
  readonly id: number;
  /** Every offered feature, including the transport's. */
  readonly features: bigint;
  readonly config: Uint8Array;
  readonly queues: number;
  /** Settles after outstanding work drains and the backend is released. */
  readonly closed: Promise<void>;
  /** Release unused hardware before handing it off. Idempotent. */
  close(): Promise<void>;
  /** For the machine or `serveDevice()` that owns the transport. */
  attach(context: VirtioConnectionContext): ConnectedVirtioDevice;
}

// A second owner must never shut down a live transport, even while the
// first owner is loading the kernel or waiting for a worker to connect.
const owned = new WeakSet<VirtioTransport>();

export function claim_transport(transport: VirtioTransport) {
  if (owned.has(transport)) return false;
  owned.add(transport);
  return true;
}

/** What the transport gives a driver, for as long as the device exists. */
export interface VirtioContext {
  /**
   * Aborts when the device starts closing, for work that is not tied to a
   * queue, such as reading a host stream. `close()` runs after it.
   */
  readonly signal: AbortSignal;
  /**
   * Keeps guest memory in place for work that outlives its kick, such as a
   * request handled alongside later ones. A reset and a close wait for it to
   * settle. A rejection crashes the machine, like a failed kick.
   */
  waitUntil(work: PromiseLike<unknown>): void;
  /** Publishes the bytes now in the driver's `config` and interrupts the guest. */
  updateConfig(): void;
}

/** Device-specific operations for {@link virtioDevice}. */
export interface VirtioDriver {
  /**
   * The virtio device ID. Lowland's kernel has drivers for 1 (net), 2 (block),
   * 3 (console), 4 (entropy), 19 (vsock) and 26 (filesystem). It ignores
   * devices of any other kind.
   */
  readonly id: number;
  /** How many virtqueues the device has. */
  readonly queues: number;
  /** Device-specific feature bits. The transport's are added automatically. */
  readonly features?: bigint;
  /**
   * The device's configuration space, at most 256 bytes. Change the bytes in
   * place, then call `updateConfig()`. Its size is fixed.
   */
  readonly config?: Uint8Array;
  /**
   * Drain available chains and release each with the byte count written.
   * Kicks on the same queue are serialized and coalesced, so await host I/O
   * here, never another kick on this queue. A thrown error crashes the machine.
   *
   * `signal` aborts when the guest takes the queue back, by a reset or because
   * the device closes. The guest waits for the kick to settle, so stop waiting
   * for anything that may never happen, such as a reader of the output.
   */
  kick(index: number, queue: Virtqueue, signal: AbortSignal): void | PromiseLike<void>;
  /** Forget guest state after a driver reset. No kick or `waitUntil` work is in flight. */
  reset?(): void | PromiseLike<void>;
  /** Release the backend, once, after the last kick and `waitUntil` work settles. */
  close?(): void | PromiseLike<void>;
}

/**
 * Build a device on the common virtio transport: feature negotiation, packed
 * virtqueues, interrupts and orderly reset. The kernel must include a driver
 * for the virtio ID and feature bits.
 *
 * Buffers are the guest's own memory. Use them only until the chain is
 * released, or until the kick or `waitUntil` work holding them settles. Copy
 * bytes to keep them, or to check them before acting on them, because the
 * guest can change them at any time.
 */
export function virtioDevice(setup: (context: VirtioContext) => VirtioDriver): VirtioDevice {
  return { virtio: new DriverTransport(setup) };
}

interface QueueState {
  queue: PackedVirtqueue;
  /** Aborted when the guest takes the queue back. */
  lifetime: AbortController;
}

interface Attachment {
  revoke(): void;
  update_config?(): void;
}

class DriverTransport implements VirtioTransport {
  readonly id: number;
  readonly features: bigint;
  readonly config: Uint8Array;
  readonly queues: number;
  readonly closed: Promise<void>;

  readonly #driver: VirtioDriver;
  readonly #lifetime = new AbortController();
  readonly #closed = Promise.withResolvers<void>();
  /** Kicks, resets and `waitUntil` work, all of which may hold guest memory. */
  readonly #active = new Set<Promise<void>>();
  #attachment: Attachment | undefined;
  #config_pending = false;
  #on_error: (error: unknown) => void = () => {};

  constructor(setup: (context: VirtioContext) => VirtioDriver) {
    this.closed = this.#closed.promise;
    // Lifecycle promises do not cause unhandled rejections merely because a
    // consumer chooses not to observe them.
    void this.closed.catch(() => {});
    const driver = setup({
      signal: this.#lifetime.signal,
      waitUntil: (work) => this.#wait_until(work),
      updateConfig: () => this.#update_config(),
    });
    const { id, queues, features = 0n, config = new Uint8Array() } = driver;
    assert(Number.isInteger(id) && id > 0 && id <= 0xffffffff, "invalid virtio device ID");
    assert(
      Number.isInteger(queues) && queues >= 0 && queues <= 0xffff,
      "invalid virtio queue count",
    );
    assert(config.byteLength <= 256, "virtio config exceeds 256 bytes");
    this.#driver = driver;
    this.id = id;
    this.queues = queues;
    this.config = config;
    this.features =
      TransportFeatures.VERSION_1 |
      TransportFeatures.RING_PACKED |
      TransportFeatures.INDIRECT_DESC |
      features;
  }

  get #stopped() {
    return this.#lifetime.signal.aborted;
  }

  #update_config() {
    if (this.#stopped) return;
    if (this.#attachment?.update_config) this.#attachment.update_config();
    else this.#config_pending = true;
  }

  #wait_until(work: PromiseLike<unknown>) {
    const settled = Promise.resolve(work).then(() => {});
    this.#active.add(settled);
    // Leave the active set before reporting: the report may close the device,
    // and closing waits for the active set to empty.
    void settled
      .finally(() => this.#active.delete(settled))
      .catch((error) => {
        this.#on_error(error);
      });
  }

  // Register before calling into the driver. Both kick and reset can
  // reentrantly start a close, which must wait for the call to finish.
  #track(run: () => void | PromiseLike<void>): Promise<void> {
    const completion = Promise.withResolvers<void>();
    this.#active.add(completion.promise);
    try {
      completion.resolve(run());
    } catch (error) {
      completion.reject(error);
    }
    return completion.promise.finally(() => this.#active.delete(completion.promise));
  }

  close(): Promise<void> {
    if (this.#stopped) return this.closed;
    this.#on_error = () => {};
    this.#lifetime.abort();
    this.#attachment?.revoke();
    this.#attachment = undefined;
    void (async () => {
      let failure: PromiseRejectedResult | undefined;
      // Work in flight may start more before it settles.
      while (this.#active.size > 0) {
        const results = await Promise.allSettled(this.#active);
        failure ??= results.find((result) => result.status === "rejected");
      }
      try {
        await this.#driver.close?.();
      } catch (reason) {
        failure ??= { status: "rejected", reason };
      }
      if (failure) throw failure.reason;
    })().then(this.#closed.resolve, this.#closed.reject);
    return this.closed;
  }

  attach(context: VirtioConnectionContext): ConnectedVirtioDevice {
    assert(!this.#stopped, "cannot attach a closed virtio device");
    assert(!this.#attachment, "virtio device is already attached");
    this.#on_error = context.on_error;
    const states: (QueueState | undefined)[] = [];
    // Notifications outlive the queue they arrived on: Linux can notify a
    // queue as it is enabled, and a kick can settle after its queue is gone.
    const pending = new Set<number>();
    const kicking = new Set<number>();
    const check_queue = (vq: number) =>
      assert(vq >= 0 && vq < this.queues, `virtio device has no queue ${vq}`);

    const drain = async (vq: number) => {
      if (kicking.has(vq)) return;
      kicking.add(vq);
      try {
        for (let state; pending.has(vq) && (state = states[vq]);) {
          const { queue, lifetime } = state;
          pending.delete(vq);
          try {
            await this.#track(() => this.#driver.kick(vq, queue, lifetime.signal));
          } catch (error) {
            // A kick that failed because it lost its queue is not a failure.
            if (states[vq] !== state) continue;
            context.on_error(error);
            return;
          }
        }
      } finally {
        kicking.delete(vq);
      }
    };

    const disable_queue = (vq: number) => {
      pending.delete(vq);
      const state = states[vq];
      if (!state) return;
      states[vq] = undefined;
      state.queue.invalidate();
      state.lifetime.abort();
    };
    const revoke = () => {
      for (const vq of states.keys()) disable_queue(vq);
      pending.clear();
    };
    const attachment: Attachment = { revoke };
    this.#attachment = attachment;

    return {
      set_features: (features) => {
        assert(
          features === this.features,
          "the kernel should accept every feature we offer, and no more",
        );
      },
      setup: (config_irq, config_address, config_length) => {
        assert(config_length >= this.config.byteLength, "config space too small");
        const config = context.config_target
          ? context.config_target(config_length)
          : new Uint8Array(context.memory.buffer, config_address, config_length);
        config.set(this.config);
        attachment.update_config = () => {
          config.set(this.config);
          if (context.publish_config) context.publish_config(config_irq, config.slice(), true);
          else context.trigger_irq(config_irq);
        };
        context.publish_config?.(config_irq, config.slice(), false);
        if (this.#config_pending) {
          this.#config_pending = false;
          this.#update_config();
        }
      },
      enable_queue: (vq, size, descriptor_address, irq) => {
        check_queue(vq);
        if (this.#stopped) return;
        const was_pending = pending.has(vq);
        disable_queue(vq);
        let armed = false;
        const queue = new PackedVirtqueue(
          context.memory,
          size,
          descriptor_address,
          (completion) => {
            if (context.publish_completion) {
              context.publish_completion(vq, irq, completion);
              return;
            }
            publish_virtqueue_completion(context.memory, completion);
            // Batch interrupts for completions published in one turn.
            if (armed) return;
            armed = true;
            queueMicrotask(() => {
              armed = false;
              if (states[vq]?.queue === queue) context.trigger_irq(irq);
            });
          },
          () => context.queue_is_current?.(vq) ?? true,
        );
        states[vq] = { queue, lifetime: new AbortController() };
        if (!was_pending) return;
        pending.add(vq);
        void drain(vq);
      },
      disable_queue,
      notify: (vq) => {
        check_queue(vq);
        if (this.#stopped) return;
        pending.add(vq);
        void drain(vq);
      },
      reset: async () => {
        revoke();
        // The guest reuses its memory once this settles, so everything that
        // may hold a buffer must have finished with it.
        while (this.#active.size > 0) await Promise.allSettled(this.#active);
        if (this.#stopped) return;
        await this.#track(() => this.#driver.reset?.());
      },
    };
  }
}
