// SPDX-License-Identifier: MIT
import { assert } from "../internal/assert.js";
import { PackedVirtqueue, publish_virtqueue_completion, TransportFeatures, } from "./queue.js";
// A second owner must never shut down a live transport, even while the
// first owner is loading the kernel or waiting for a worker to connect.
const owned = new WeakSet();
export function claim_transport(transport) {
    if (owned.has(transport))
        return false;
    owned.add(transport);
    return true;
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
export function virtioDevice(setup) {
    return { virtio: new DriverTransport(setup) };
}
class DriverTransport {
    id;
    features;
    config;
    queues;
    closed;
    #driver;
    #lifetime = new AbortController();
    #closed = Promise.withResolvers();
    /** Kicks, resets and `waitUntil` work, all of which may hold guest memory. */
    #active = new Set();
    #attachment;
    #config_pending = false;
    #on_error = () => { };
    constructor(setup) {
        this.closed = this.#closed.promise;
        // Lifecycle promises do not cause unhandled rejections merely because a
        // consumer chooses not to observe them.
        void this.closed.catch(() => { });
        const driver = setup({
            signal: this.#lifetime.signal,
            waitUntil: (work) => this.#wait_until(work),
            updateConfig: () => this.#update_config(),
        });
        const { id, queues, features = 0n, config = new Uint8Array() } = driver;
        assert(Number.isInteger(id) && id > 0 && id <= 0xffffffff, "invalid virtio device ID");
        assert(Number.isInteger(queues) && queues >= 0 && queues <= 0xffff, "invalid virtio queue count");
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
        if (this.#stopped)
            return;
        if (this.#attachment?.update_config)
            this.#attachment.update_config();
        else
            this.#config_pending = true;
    }
    #wait_until(work) {
        const settled = Promise.resolve(work).then(() => { });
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
    #track(run) {
        const completion = Promise.withResolvers();
        this.#active.add(completion.promise);
        try {
            completion.resolve(run());
        }
        catch (error) {
            completion.reject(error);
        }
        return completion.promise.finally(() => this.#active.delete(completion.promise));
    }
    close() {
        if (this.#stopped)
            return this.closed;
        this.#on_error = () => { };
        this.#lifetime.abort();
        this.#attachment?.revoke();
        this.#attachment = undefined;
        void (async () => {
            let failure;
            // Work in flight may start more before it settles.
            while (this.#active.size > 0) {
                const results = await Promise.allSettled(this.#active);
                failure ??= results.find((result) => result.status === "rejected");
            }
            try {
                await this.#driver.close?.();
            }
            catch (reason) {
                failure ??= { status: "rejected", reason };
            }
            if (failure)
                throw failure.reason;
        })().then(this.#closed.resolve, this.#closed.reject);
        return this.closed;
    }
    attach(context) {
        assert(!this.#stopped, "cannot attach a closed virtio device");
        assert(!this.#attachment, "virtio device is already attached");
        this.#on_error = context.on_error;
        const states = [];
        // Notifications outlive the queue they arrived on: Linux can notify a
        // queue as it is enabled, and a kick can settle after its queue is gone.
        const pending = new Set();
        const kicking = new Set();
        const check_queue = (vq) => assert(vq >= 0 && vq < this.queues, `virtio device has no queue ${vq}`);
        const drain = async (vq) => {
            if (kicking.has(vq))
                return;
            kicking.add(vq);
            try {
                for (let state; pending.has(vq) && (state = states[vq]);) {
                    const { queue, lifetime } = state;
                    pending.delete(vq);
                    try {
                        await this.#track(() => this.#driver.kick(vq, queue, lifetime.signal));
                    }
                    catch (error) {
                        // A kick that failed because it lost its queue is not a failure.
                        if (states[vq] !== state)
                            continue;
                        context.on_error(error);
                        return;
                    }
                }
            }
            finally {
                kicking.delete(vq);
            }
        };
        const disable_queue = (vq) => {
            pending.delete(vq);
            const state = states[vq];
            if (!state)
                return;
            states[vq] = undefined;
            state.queue.invalidate();
            state.lifetime.abort();
        };
        const revoke = () => {
            for (const vq of states.keys())
                disable_queue(vq);
            pending.clear();
        };
        const attachment = { revoke };
        this.#attachment = attachment;
        return {
            set_features: (features) => {
                assert(features === this.features, "the kernel should accept every feature we offer, and no more");
            },
            setup: (config_irq, config_address, config_length) => {
                assert(config_length >= this.config.byteLength, "config space too small");
                const config = context.config_target
                    ? context.config_target(config_length)
                    : new Uint8Array(context.memory.buffer, config_address, config_length);
                config.set(this.config);
                attachment.update_config = () => {
                    config.set(this.config);
                    if (context.publish_config)
                        context.publish_config(config_irq, config.slice(), true);
                    else
                        context.trigger_irq(config_irq);
                };
                context.publish_config?.(config_irq, config.slice(), false);
                if (this.#config_pending) {
                    this.#config_pending = false;
                    this.#update_config();
                }
            },
            enable_queue: (vq, size, descriptor_address, irq) => {
                check_queue(vq);
                if (this.#stopped)
                    return;
                const was_pending = pending.has(vq);
                disable_queue(vq);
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
                        if (states[vq]?.queue === queue)
                            context.trigger_irq(irq);
                    });
                }, () => context.queue_is_current?.(vq) ?? true);
                states[vq] = { queue, lifetime: new AbortController() };
                if (!was_pending)
                    return;
                pending.add(vq);
                void drain(vq);
            },
            disable_queue,
            notify: (vq) => {
                check_queue(vq);
                if (this.#stopped)
                    return;
                pending.add(vq);
                void drain(vq);
            },
            reset: async () => {
                revoke();
                // The guest reuses its memory once this settles, so everything that
                // may hold a buffer must have finished with it.
                while (this.#active.size > 0)
                    await Promise.allSettled(this.#active);
                if (this.#stopped)
                    return;
                await this.#track(() => this.#driver.reset?.());
            },
        };
    }
}
