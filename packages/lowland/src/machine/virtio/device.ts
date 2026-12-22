// SPDX-License-Identifier: MIT

import { assert } from "../util.ts";
import {
  PackedVirtqueue,
  publish_virtqueue_completion,
  TransportFeatures,
  type Virtqueue,
  type VirtqueueCompletion,
} from "./queue.ts";

/** An uncompressed newc archive, or an archive that is still loading. */
export type InitramfsArchive = Uint8Array | PromiseLike<Uint8Array>;

/** Wiring for one machine. Records can be spread and combined freely.
 * Each live transport belongs to a single machine, even across copies of the record.
 */
export interface Device {
  readonly virtio?: VirtioTransport;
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
  /** @internal */
  attach(context: VirtioConnectionContext): ConnectedVirtioDevice;
}

/** Device-specific operations for {@link virtioDevice}. */
export interface VirtioDriver {
  /** The virtio device ID, such as 1 for net or 3 for console. */
  id: number;
  queues: number;
  /** Device-specific feature bits. The transport's are added automatically. */
  features?: bigint;
  /** The device's configuration space, at most 256 bytes. */
  config?: Uint8Array;
  /**
   * Drain available chains and release each with the byte count written.
   * Kicks on the same queue are serialized and coalesced. Await host I/O here,
   * never another kick on this queue. A thrown error crashes the machine.
   */
  kick(index: number, queue: Virtqueue): void | PromiseLike<void>;
  /** Forget guest state on driver reset. The transport revokes queues first. */
  reset?(): void | PromiseLike<void>;
  /** Release the backend once, after the final outstanding kick settles. */
  close?(): void | PromiseLike<void>;
}

/** Build a device using copied descriptor buffers and packed virtqueues.
 * The kernel must include a driver for the supplied virtio ID and feature bits.
 * Copying lets the guest reuse memory safely even when a kick outlives a reset.
 */
export function virtioDevice(driver: VirtioDriver): VirtioDevice {
  return { virtio: new DriverDevice(driver) };
}

interface VirtioDeviceOptions extends Omit<VirtioDriver, "kick" | "reset" | "close"> {
  /**
   * Present descriptors as views of guest memory instead of copies. A guest
   * reset then waits for the device's kicks and spawned work in flight, so
   * that work must stop touching its views when it settles.
   */
  views?: boolean;
}

interface QueueState {
  queue: PackedVirtqueue | undefined;
  /** A kernel notification arrived while its previous kick was in flight. */
  pending: boolean;
  notifying: boolean;
}

/** The base of every device implemented on this side of the bus. */
export abstract class LocalDevice implements VirtioTransport {
  readonly id: number;
  readonly features: bigint;
  /** Mutate in place, then call `update_config()`. Its size is fixed. */
  readonly config: Uint8Array;
  readonly queues: number;
  readonly closed: Promise<void>;

  #closed = Promise.withResolvers<void>();
  #stopped = false;
  #active = new Set<Promise<void>>();
  #attached: { config: Uint8Array; raise(): void } | undefined;
  #config_pending = false;
  #views: boolean;
  #on_error: (error: unknown) => void = () => {};
  #revoke?: () => void;

  constructor({
    id,
    queues,
    features = 0n,
    config = new Uint8Array(),
    views = false,
  }: VirtioDeviceOptions) {
    assert(Number.isInteger(id) && id > 0 && id <= 0xffffffff, "invalid virtio device ID");
    assert(
      Number.isInteger(queues) && queues >= 0 && queues <= 0xffff,
      "invalid virtio queue count",
    );
    assert(config.byteLength <= 256, "virtio config exceeds 256 bytes");
    this.id = id;
    this.#views = views;
    this.queues = queues;
    this.features =
      TransportFeatures.VERSION_1 |
      TransportFeatures.RING_PACKED |
      TransportFeatures.INDIRECT_DESC |
      features;
    this.config = config;
    this.closed = this.#closed.promise;
    // Lifecycle promises do not cause unhandled rejections merely because a
    // consumer chooses not to observe them.
    void this.closed.catch(() => {});
  }

  /**
   * Called when the guest notifies `vq`, once per kick, and settled before
   * the next kick on that queue is delivered: kicks that arrive meanwhile are
   * coalesced into one follow-up call. A kick must therefore never await
   * guest activity - more chains, or another kick - because kicks only reach
   * a settled handler. Host data that waits for guest buffers belongs in an
   * `RxQueue`. Awaiting host I/O is fine. Errors are reported to the machine.
   */
  protected abstract kick(vq: number, queue: Virtqueue): void | PromiseLike<void>;

  /** The guest reset the device: drop guest-owned state, keep host state. */
  protected reset(): void | PromiseLike<void> {}

  /** Synchronously starts whatever cancellation in-flight kicks need to settle. */
  protected stop(): void {}

  /** Releases the backend, after in-flight kicks have settled. Called once. */
  protected close_backend(): void | PromiseLike<void> {}

  /** Whether the device has started shutting down. */
  protected get stopped() {
    return this.#stopped;
  }

  /** Publishes `config` to the guest and raises a config-change interrupt. */
  protected update_config() {
    if (this.#stopped) return;
    if (!this.#attached) {
      this.#config_pending = true;
      return;
    }
    this.#attached.config.set(this.config);
    this.#attached.raise();
  }

  /**
   * Runs work that outlives its kick, such as a request processed
   * concurrently with later ones. Shutdown waits for it before `close_backend()`, and
   * a failure is reported to the machine like a failed kick.
   */
  protected spawn(work: Promise<void>) {
    this.#active.add(work);
    // Leave the active set before reporting: the report may shut the device
    // down, and shutdown waits for the active set to empty.
    void work
      .finally(() => this.#active.delete(work))
      .catch((error) => {
        this.#on_error(error);
      });
  }

  close(): Promise<void> {
    if (this.#stopped) return this.closed;
    this.#stopped = true;
    this.#revoke?.();
    this.#revoke = undefined;
    this.#attached = undefined;
    this.#on_error = () => {};
    void (async () => {
      let failure: PromiseRejectedResult | undefined;
      try {
        this.stop();
      } catch (reason) {
        failure = { status: "rejected", reason };
      }
      // Work in flight may spawn more before it settles.
      while (this.#active.size > 0) {
        const results = await Promise.allSettled(this.#active);
        failure ??= results.find((result) => result.status === "rejected");
      }
      try {
        await this.close_backend();
      } catch (reason) {
        failure ??= { status: "rejected", reason };
      }
      if (failure) throw failure.reason;
    })().then(this.#closed.resolve, this.#closed.reject);
    return this.closed;
  }

  // Register before calling into the driver. Both kick and reset can
  // reentrantly start shutdown, which must wait for the call to finish.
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

  attach(context: VirtioConnectionContext): ConnectedVirtioDevice {
    assert(!this.#stopped, "cannot attach a closed virtio device");
    assert(!this.#revoke, "virtio device is already attached");
    this.#on_error = context.on_error;
    const queues: QueueState[] = [];
    const queue_state = (vq: number) => {
      assert(vq >= 0 && vq < this.queues, `virtio device has no queue ${vq}`);
      return (queues[vq] ??= { queue: undefined, pending: false, notifying: false });
    };

    const drain = async (vq: number) => {
      const state = queue_state(vq);
      if (state.notifying || !state.queue) return;
      state.notifying = true;
      try {
        do {
          state.pending = false;
          const queue = state.queue;
          await this.#track(() => this.kick(vq, queue));
        } while (state.pending && state.queue);
      } catch (error) {
        if (state.queue) context.on_error(error);
      } finally {
        state.notifying = false;
      }
    };

    const revoke = () => {
      for (const state of queues) {
        if (!state) continue;
        state.queue?.invalidate();
        state.queue = undefined;
        state.pending = false;
      }
      queues.length = 0;
    };
    this.#revoke = revoke;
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
        this.#attached = {
          config,
          raise: () => {
            if (context.publish_config) context.publish_config(config_irq, config.slice(), true);
            else context.trigger_irq(config_irq);
          },
        };
        context.publish_config?.(config_irq, config.slice(), false);
        if (this.#config_pending) {
          this.#config_pending = false;
          this.update_config();
        }
      },
      enable_queue: (vq, size, descriptor_address, irq) => {
        if (this.#stopped) return;
        const state = queue_state(vq);
        state.queue?.invalidate();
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
              if (state.queue === queue) context.trigger_irq(irq);
            });
          },
          () => state.queue === queue && (context.queue_is_current?.(vq) ?? true),
          this.#views,
        );
        state.queue = queue;
        if (state.pending) void drain(vq);
      },
      disable_queue: (vq) => {
        const state = queues[vq];
        if (!state) return;
        state.queue?.invalidate();
        state.queue = undefined;
        state.pending = false;
      },
      notify: (vq) => {
        queue_state(vq).pending = true;
        void drain(vq);
      },
      reset: async () => {
        revoke();
        // Direct views remain usable until all work holding them settles.
        // A copied chain can only publish through the now revoked queue.
        if (this.#views) {
          while (this.#active.size) await Promise.allSettled(this.#active);
        }
        if (this.#stopped) return;
        await this.#track(() => this.reset());
      },
    };
  }
}

class DriverDevice extends LocalDevice {
  readonly #driver: VirtioDriver;

  constructor(driver: VirtioDriver) {
    super({
      id: driver.id,
      queues: driver.queues,
      config: driver.config,
      features: driver.features,
    });
    this.#driver = driver;
  }

  protected kick(index: number, queue: Virtqueue) {
    return this.#driver.kick(index, queue);
  }

  protected reset() {
    return this.#driver.reset?.();
  }

  protected close_backend() {
    return this.#driver.close?.();
  }
}
