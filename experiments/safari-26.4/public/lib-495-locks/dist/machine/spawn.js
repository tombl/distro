// SPDX-License-Identifier: MIT
// Starts the machine's CPU workers, from worker.js next to this module. Only
// the page imports this module and the worker never does: bundlers that
// follow new Worker(new URL(…, import.meta.url)), like Vite, would otherwise
// find the worker's URL inside the bundled worker and emit it a second time.
import { listen_endpoint, post_endpoint } from "../internal/endpoint.js";
import { getBuiltinModule } from "./platform.js";
function worker_handle(endpoint, terminate, handlers) {
    const stop_listening = listen_endpoint(endpoint, {
        message: handlers.on_message,
        error: handlers.on_error,
    });
    return {
        post: (message, transfer) => post_endpoint(endpoint, message, transfer),
        terminate: async () => {
            stop_listening();
            await terminate();
        },
    };
}
/**
 * Holds what is posted to a web worker until the worker has started.
 *
 * WebKit never frees a message to a worker that is terminated before it starts,
 * nor the memory in it. A machine closed while its pool fills would keep 4 GiB
 * of the address space WebKit gives a page, for as long as the page is open.
 */
export function hold_until_started(worker, { on_message, on_error }) {
    let waiting = [];
    const handle = worker_handle(worker, () => worker.terminate(), {
        on_message(message) {
            if (!waiting)
                return on_message(message);
            const messages = waiting;
            waiting = null;
            for (const [message, transfer] of messages)
                handle.post(message, transfer);
        },
        on_error,
    });
    return {
        post(message, transfer) {
            if (waiting)
                waiting.push([message, transfer]);
            else
                handle.post(message, transfer);
        },
        terminate: () => handle.terminate(),
    };
}
function spawn_web_worker(name, handlers) {
    const worker = new Worker(new URL("./worker.js", import.meta.url), {
        type: "module",
        name,
    });
    return hold_until_started(worker, handlers);
}
function spawn_node_worker(name, handlers) {
    const { Worker } = getBuiltinModule("node:worker_threads");
    const worker = new Worker(new URL("./worker.js", import.meta.url), {
        name,
    });
    return worker_handle(worker, () => worker.terminate(), handlers);
}
/** Replaceable, so tests can boot a machine on mocked workers. */
export const spawner = {
    spawn_worker: getBuiltinModule ? spawn_node_worker : spawn_web_worker,
};
