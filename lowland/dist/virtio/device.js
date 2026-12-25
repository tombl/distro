// SPDX-License-Identifier: MIT
import { assert } from "../assert.js";
import { PackedVirtqueue, publish_virtqueue_completion, TransportFeatures, } from "./queue.js";
/** The base of every device implemented on this side of the bus. */
export class VirtioDevice {
    id;
    features;
    /** Mutate in place, then call `update_config()`. Its size is fixed. */
    config;
    queues;
    closed;
    #closed = Promise.withResolvers();
    #stopped = false;
    #active = new Set();
    #attached;
    #config_pending = false;
    #views;
    #on_error = () => { };
    constructor({ id, queues, features = 0n, config = new Uint8Array(), views = false, }) {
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
        void this.closed.catch(() => { });
    }
    /**
     * The driver wrote to its config space, which `config` now holds. Changes
     * made to `config` here are what the driver reads next.
     */
    config_written() { }
    /** The guest reset the device: drop guest-owned state, keep host state. */
    reset() { }
    /** Synchronously starts whatever cancellation in-flight kicks need to settle. */
    stop() { }
    /** Releases the backend, after in-flight kicks have settled. Called once. */
    close() { }
    /** Whether the device has started shutting down. */
    get stopped() {
        return this.#stopped;
    }
    /** Publishes `config` to the guest and raises a config-change interrupt. */
    update_config() {
        if (this.#stopped)
            return;
        if (!this.#attached) {
            this.#config_pending = true;
            return;
        }
        this.#attached.config.set(this.config);
        this.#attached.raise();
    }
    /**
     * Runs work that outlives its kick, such as a request processed
     * concurrently with later ones. Shutdown waits for it before `close()`, and
     * a failure is reported to the machine like a failed kick.
     */
    spawn(work) {
        this.#active.add(work);
        // Leave the active set before reporting: the report may shut the device
        // down, and shutdown waits for the active set to empty.
        void work
            .finally(() => this.#active.delete(work))
            .catch((error) => {
            this.#on_error(error);
        });
    }
    shutdown() {
        if (this.#stopped)
            return this.closed;
        this.#stopped = true;
        void (async () => {
            let failure;
            try {
                this.stop();
            }
            catch (reason) {
                failure = { status: "rejected", reason };
            }
            // Work in flight may spawn more before it settles.
            while (this.#active.size > 0) {
                const results = await Promise.allSettled(this.#active);
                failure ??= results.find((result) => result.status === "rejected");
            }
            try {
                await this.close();
            }
            catch (reason) {
                failure ??= { status: "rejected", reason };
            }
            if (failure)
                throw failure.reason;
        })().then(this.#closed.resolve, this.#closed.reject);
        return this.closed;
    }
    #dispatch(vq, queue) {
        if (this.#stopped)
            return;
        const completion = Promise.withResolvers();
        // Track the kick before running it, so a kick that reentrantly shuts the
        // device down is still awaited before close().
        this.#active.add(completion.promise);
        try {
            Promise.resolve(this.kick(vq, queue)).then(completion.resolve, completion.reject);
        }
        catch (error) {
            completion.reject(error);
        }
        void completion.promise.finally(() => this.#active.delete(completion.promise)).catch(() => { });
        return completion.promise;
    }
    attach(context) {
        assert(!this.#stopped, "cannot attach a closed virtio device");
        assert(!this.#attached, "virtio device is already attached");
        this.#on_error = context.on_error;
        const queues = Array.from({ length: this.queues }, () => ({
            pending: false,
            notifying: false,
        }));
        const drain = async (vq) => {
            const state = queues[vq];
            if (state.notifying || !state.queue)
                return;
            state.notifying = true;
            try {
                do {
                    state.pending = false;
                    await this.#dispatch(vq, state.queue);
                } while (state.pending && state.queue);
            }
            catch (error) {
                context.on_error(error);
            }
            finally {
                state.notifying = false;
            }
        };
        return {
            set_features: (features) => {
                assert(features === this.features, "the kernel should accept every feature we offer, and no more");
            },
            setup: (config_irq, config_address, config_length) => {
                const config = context.config_target
                    ? context.config_target(config_length)
                    : new Uint8Array(context.memory.buffer, config_address, config_length);
                config.set(this.config);
                this.#attached = {
                    config,
                    raise: () => {
                        if (context.publish_config)
                            context.publish_config(config_irq, config.slice(), true);
                        else
                            context.trigger_irq(config_irq);
                    },
                };
                context.publish_config?.(config_irq, config.slice(), false);
                if (this.#config_pending) {
                    this.#config_pending = false;
                    this.update_config();
                }
            },
            enable_queue: (vq, size, descriptor_address, irq) => {
                const state = queues[vq];
                state.queue = undefined;
                let armed = false;
                const queue = new PackedVirtqueue(context.memory, size, descriptor_address, (completion) => {
                    if (context.publish_completion) {
                        context.publish_completion(vq, irq, completion);
                        return;
                    }
                    publish_virtqueue_completion(context.memory, completion);
                    // Batch interrupts for completions published in one turn.
                    if (armed)
                        return;
                    armed = true;
                    queueMicrotask(() => {
                        armed = false;
                        if (state.queue === queue)
                            context.trigger_irq(irq);
                    });
                }, () => state.queue === queue && (context.queue_is_current?.(vq) ?? true), this.#views);
                state.queue = queue;
                if (state.pending)
                    void drain(vq);
            },
            disable_queue: (vq) => {
                const state = queues[vq];
                state.queue = undefined;
                state.pending = false;
            },
            notify: (vq) => {
                queues[vq].pending = true;
                void drain(vq);
            },
            config_written: () => {
                if (!this.#attached || this.#stopped)
                    return;
                const { config } = this.#attached;
                this.config.set(config.subarray(0, this.config.length));
                this.config_written();
                config.set(this.config);
            },
            reset: () => {
                for (const state of queues) {
                    state.queue = undefined;
                    state.pending = false;
                }
                if (!this.#stopped)
                    this.reset();
                // Copies keep stale work away from guest memory. Views do not, so
                // the guest must wait for the work that holds them.
                if (!this.#views)
                    return Promise.resolve();
                return Promise.allSettled(this.#active).then(() => { });
            },
        };
    }
}
