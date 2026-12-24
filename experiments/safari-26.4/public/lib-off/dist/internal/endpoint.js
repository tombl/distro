// SPDX-License-Identifier: MIT
const as_error = (value, fallback) => value instanceof Error ? value : new Error(fallback);
// Node's MessagePort implements both interfaces. Its EventTarget side wraps
// every message in a MessageEvent, which loads undici on first use: ~30 ms of
// CPU in each worker. Its emitter side delivers the data directly. Any other
// endpoint keeps the interface it already used.
const is_node_port = (endpoint) => typeof MessagePort === "function" &&
    endpoint instanceof MessagePort &&
    typeof endpoint.on === "function";
/** @internal */
export function listen_endpoint(endpoint, handlers) {
    if (!is_node_port(endpoint) && "addEventListener" in endpoint) {
        const on_message = (event) => handlers.message(event.data);
        const on_message_error = (_event) => handlers.error?.(new Error("could not deserialize endpoint message"));
        const on_error = (event) => {
            event.preventDefault();
            handlers.error?.(as_error(event.error, event.message || "worker failed"));
        };
        endpoint.addEventListener("message", on_message);
        if (handlers.error) {
            endpoint.addEventListener("messageerror", on_message_error);
            endpoint.addEventListener("error", on_error);
        }
        return () => {
            endpoint.removeEventListener("message", on_message);
            if (handlers.error) {
                endpoint.removeEventListener("messageerror", on_message_error);
                endpoint.removeEventListener("error", on_error);
            }
        };
    }
    const on_message = (message) => handlers.message(message);
    const on_message_error = (error) => handlers.error?.(as_error(error, "could not deserialize endpoint message"));
    const on_error = (error) => handlers.error?.(as_error(error, "worker failed"));
    endpoint.on("message", on_message);
    if (handlers.error) {
        endpoint.on("messageerror", on_message_error);
        endpoint.on("error", on_error);
    }
    return () => {
        endpoint.off("message", on_message);
        if (handlers.error) {
            endpoint.off("messageerror", on_message_error);
            endpoint.off("error", on_error);
        }
    };
}
/** @internal */
export function post_endpoint(endpoint, message, transfer) {
    endpoint.postMessage(message, transfer);
}
