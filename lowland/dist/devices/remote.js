// SPDX-License-Identifier: MIT
import { assert } from "../assert.js";
import { platform } from "../platform.js";
import { device_of, public_handle } from "../machine/device.js";
import { publish_virtqueue_completion } from "../virtio/queue.js";
const serialize_error = (error) => {
    const value = error instanceof Error ? error : new Error(String(error));
    return { name: value.name, message: value.message, stack: value.stack };
};
const deserialize_error = ({ name, message, stack }) => {
    const error = new Error(message);
    error.name = name;
    error.stack = stack;
    return error;
};
/**
 * Creates an attachable virtio device whose driver and queue traversal live in
 * `endpoint`, normally a dedicated Worker serving a device with `serveDevice`.
 *
 * The endpoint may instead be a MessagePort. That form is useful when the
 * caller needs to initialize a worker with other data, or serve several
 * devices from one worker. Closing the device closes this protocol and its
 * driver; ownership of the Worker or MessagePort remains with the caller. The
 * caller must keep that endpoint alive until `device.closed` settles.
 *
 * @example
 * ```ts
 * const device = await workerDevice(new Worker("./disk-worker.js", { type: "module" }));
 * ```
 */
export function workerDevice(endpoint) {
    endpoint.start?.();
    return new Promise((resolve, reject) => {
        let cleanup = () => { };
        const fail = (error) => {
            cleanup();
            reject(error);
        };
        cleanup = platform.listen(endpoint, {
            message(value) {
                const message = value;
                if (message?.type === "error") {
                    fail(deserialize_error(message.error));
                    return;
                }
                if (message?.type !== "ready")
                    return;
                // Install the device's lifetime listeners before removing the startup
                // listeners. No worker failure can fall between ready and attachment.
                const device = create_remote_device(endpoint, message);
                cleanup();
                resolve(device);
            },
            error: fail,
        });
    });
}
function create_remote_device(endpoint, ready) {
    const config = ready.config.slice();
    const close_completion = Promise.withResolvers();
    void close_completion.promise.catch(() => { });
    let connection;
    let terminal_error;
    let close_started = false;
    let cleanup = () => { };
    const fail = (error) => {
        terminal_error ??= error;
        connection?.fail(error);
        close_completion.reject(error);
    };
    const receive = (value) => {
        const message = value;
        if (message?.type === "closed") {
            cleanup();
            connection?.revoke();
            // The worker has drained its device, so nothing touches guest memory.
            connection?.release_resets();
            if (message.error) {
                const error = deserialize_error(message.error);
                connection?.fail(error);
                close_completion.reject(error);
            }
            else {
                close_completion.resolve();
            }
            return;
        }
        if (message?.type === "error" && !connection) {
            fail(deserialize_error(message.error));
            return;
        }
        connection?.receive(message);
    };
    const endpoint_failure = (error) => {
        cleanup();
        fail(error);
    };
    cleanup = platform.listen(endpoint, {
        message: receive,
        error: endpoint_failure,
    });
    const transport = {
        id: ready.device_id,
        features: ready.features,
        config,
        queues: ready.queues,
        closed: close_completion.promise,
        attach(context) {
            assert(!connection, "remote virtio device is already attached");
            if (terminal_error)
                throw terminal_error;
            connection = connect_remote_device(endpoint, transport, context);
            return connection.device;
        },
        shutdown() {
            if (close_started)
                return close_completion.promise;
            close_started = true;
            connection?.revoke();
            endpoint.postMessage({ type: "close" });
            return close_completion.promise;
        },
    };
    return public_handle(transport, {});
}
function connect_remote_device(endpoint, transport, context) {
    // Slot zero revokes the whole device; the remaining slots revoke individual
    // queues. Reset changes slot zero synchronously on the main thread. A worker
    // may finish old work, but its completion cannot pass the main-thread check.
    const control_buffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * (1 + transport.queues));
    const control = new Int32Array(control_buffer);
    let config_target;
    let failed = false;
    // Resets the worker has not yet acknowledged, oldest first. Only the
    // worker can say it has finished with guest memory: a reset is released by
    // its acknowledgement or by the worker's report that its device has closed,
    // never by revocation or failure alone. A worker that never answers leaves
    // the guest waiting, which is harmless once the machine has failed.
    const resets = [];
    const fail = (error) => {
        if (failed)
            return;
        failed = true;
        Atomics.add(control, 0, 1);
        context.on_error(error);
    };
    const receive = (message) => {
        switch (message?.type) {
            case "complete": {
                if (Atomics.load(control, 0) !== message.device_epoch ||
                    Atomics.load(control, 1 + message.vq) !== message.queue_epoch)
                    return;
                publish_virtqueue_completion(context.memory, message.completion);
                context.trigger_irq(message.irq);
                return;
            }
            case "config":
                transport.config.set(message.config.subarray(0, transport.config.byteLength));
                config_target?.set(message.config);
                if (message.interrupt)
                    context.trigger_irq(message.irq);
                return;
            case "reset_done":
                resets.shift()?.();
                return;
            case "error":
                fail(deserialize_error(message.error));
                return;
        }
    };
    endpoint.postMessage({
        type: "bind",
        memory: context.memory,
        control: control_buffer,
    });
    const device = {
        set_features(features) {
            endpoint.postMessage({ type: "features", features });
        },
        setup(config_irq, config_address, config_length) {
            config_target = new Uint8Array(context.memory.buffer, config_address, config_length);
            config_target.set(transport.config);
            endpoint.postMessage({ type: "setup", config_irq, config_length });
        },
        enable_queue(vq, size, descriptor_address, irq) {
            Atomics.add(control, 1 + vq, 1);
            const queue_epoch = Atomics.load(control, 1 + vq);
            const device_epoch = Atomics.load(control, 0);
            endpoint.postMessage({
                type: "enable",
                vq,
                size,
                descriptor_address,
                irq,
                device_epoch,
                queue_epoch,
            });
        },
        disable_queue(vq) {
            Atomics.add(control, 1 + vq, 1);
            endpoint.postMessage({ type: "disable", vq });
        },
        notify(vq) {
            endpoint.postMessage({ type: "notify", vq });
        },
        reset() {
            // This executes inside the synchronous Wasm import. Since completions are
            // also committed on this thread, none can interleave between revocation
            // and the rest of reset. The worker may still be touching guest memory
            // in place, though, so the guest waits for it to say it has finished.
            Atomics.add(control, 0, 1);
            const done = new Promise((resolve) => resets.push(resolve));
            endpoint.postMessage({ type: "reset" });
            return done;
        },
    };
    return {
        device,
        receive,
        fail,
        revoke() {
            Atomics.add(control, 0, 1);
        },
        release_resets() {
            for (const resolve of resets.splice(0))
                resolve();
        },
    };
}
/**
 * Serves `device` over `endpoint` for `workerDevice` to attach to a machine.
 * In a dedicated worker, the usual endpoint is `self`; a MessagePort is useful
 * when the worker needs other initialization or serves more than one device.
 *
 * @example
 * ```ts
 * serveDevice(self, blockDevice(storage));
 * ```
 */
export function serveDevice(endpoint, handle) {
    const device = device_of(handle);
    const description = {
        device_id: device.id,
        features: device.features,
        config: device.config,
        queues: device.queues,
    };
    let connected;
    let control;
    let device_epoch = 0;
    const queue_epochs = new Int32Array(description.queues);
    let closing = false;
    const send_error = (error) => endpoint.postMessage({
        type: "error",
        error: serialize_error(error),
    });
    let stop_listening = () => { };
    const on_message = (value) => {
        const message = value;
        try {
            switch (message?.type) {
                case "bind":
                    message.memory.grow(0);
                    control = new Int32Array(message.control);
                    connected = device.attach({
                        memory: message.memory,
                        trigger_irq: () => assert(false, "remote interrupts are published with state"),
                        on_error: send_error,
                        config_target: (length) => new Uint8Array(length),
                        publish_config: (irq, value, interrupt) => {
                            const copy = value.slice();
                            endpoint.postMessage({ type: "config", irq, config: copy, interrupt }, [copy.buffer]);
                        },
                        queue_is_current: (vq) => Atomics.load(control, 0) === device_epoch &&
                            Atomics.load(control, 1 + vq) === queue_epochs[vq],
                        publish_completion: (vq, irq, completion) => {
                            // A chain's outputs may share one buffer, which can be transferred once.
                            const transfer = [...new Set(completion.outputs.map(({ data }) => data.buffer))];
                            endpoint.postMessage({
                                type: "complete",
                                vq,
                                irq,
                                device_epoch,
                                queue_epoch: queue_epochs[vq],
                                completion,
                            }, transfer);
                        },
                    });
                    return;
                case "features":
                    connected?.set_features(message.features);
                    return;
                case "setup":
                    connected?.setup(message.config_irq, 0, message.config_length);
                    return;
                case "enable":
                    device_epoch = message.device_epoch;
                    queue_epochs[message.vq] = message.queue_epoch;
                    connected?.enable_queue(message.vq, message.size, message.descriptor_address, message.irq);
                    return;
                case "disable":
                    connected?.disable_queue(message.vq);
                    return;
                case "notify":
                    connected?.notify(message.vq);
                    return;
                case "reset":
                    device_epoch = Atomics.load(control, 0);
                    void (connected?.reset() ?? Promise.resolve()).then(() => endpoint.postMessage({ type: "reset_done" }));
                    return;
                case "close":
                    if (closing)
                        return;
                    closing = true;
                    void device.shutdown().then(() => {
                        stop_listening();
                        endpoint.postMessage({ type: "closed" });
                    }, (error) => {
                        stop_listening();
                        endpoint.postMessage({
                            type: "closed",
                            error: serialize_error(error),
                        });
                    });
                    return;
            }
        }
        catch (error) {
            send_error(error);
        }
    };
    stop_listening = platform.listen(endpoint, { message: on_message });
    endpoint.start?.();
    const ready_config = description.config.slice();
    endpoint.postMessage({ type: "ready", ...description, config: ready_config }, [ready_config.buffer]);
}
/**
 * Reports over `endpoint` that the device could not be set up, instead of
 * serving it: `workerDevice` rejects with an error carrying the same `name`
 * and `message`. An error left uncaught in a worker reaches the page without
 * either.
 *
 * @example
 * ```ts
 * try {
 *   // Throws NoModificationAllowedError (InvalidStateError in WebKit) while
 *   // another tab holds the file.
 *   const access = await file.createSyncAccessHandle();
 *   // `storage(access)` builds the application's BlockStorage over the handle.
 *   serveDevice(self, blockDevice(storage(access)));
 * } catch (error) {
 *   serveDeviceError(self, error);
 * }
 * ```
 */
export function serveDeviceError(endpoint, error) {
    endpoint.postMessage({ type: "error", error: serialize_error(error) });
}
