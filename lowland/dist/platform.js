// SPDX-License-Identifier: MIT
const as_error = (value, fallback) => value instanceof Error ? value : new Error(fallback);
async function fetch_ok(url) {
    const response = await fetch(url);
    if (!response.ok)
        throw new Error(`failed to load ${url}: ${response.status}`);
    return response;
}
const web = {
    async read(url) {
        return new Uint8Array(await (await fetch_ok(url)).arrayBuffer());
    },
    async read_wasm(url) {
        const response = await fetch_ok(url);
        // Browsers cache compiled code only for the streaming functions.
        const module = await WebAssembly.compileStreaming(response.clone());
        return { module, bytes: new Uint8Array(await response.arrayBuffer()) };
    },
    spawn_worker(name) {
        // Bundlers find the worker by this exact expression.
        return new Worker(new URL("./machine/worker.js", import.meta.url), { type: "module", name });
    },
    parent: globalThis,
    exit() {
        self.close();
    },
    listen(endpoint, { message, error }) {
        const target = endpoint;
        const on_message = (event) => message(event.data);
        target.addEventListener("message", on_message);
        if (!error)
            return () => target.removeEventListener("message", on_message);
        const on_message_error = () => error(new Error("could not deserialize endpoint message"));
        const on_error = (event) => {
            event.preventDefault();
            error(as_error(event.error, event.message || "worker failed"));
        };
        target.addEventListener("messageerror", on_message_error);
        target.addEventListener("error", on_error);
        return () => {
            target.removeEventListener("message", on_message);
            target.removeEventListener("messageerror", on_message_error);
            target.removeEventListener("error", on_error);
        };
    },
};
function node(process) {
    const { readFile: read } = process.getBuiltinModule("node:fs/promises");
    const { Worker, parentPort: parent } = process.getBuiltinModule("node:worker_threads");
    return {
        read,
        async read_wasm(url) {
            const bytes = await read(url);
            return { bytes, module: await WebAssembly.compile(bytes) };
        },
        spawn_worker(name) {
            return new Worker(new URL("./machine/worker.js", import.meta.url), { name });
        },
        parent,
        exit() {
            process.exit(0);
        },
        // Node's MessagePort is an EventTarget too, but that side loads undici on
        // first use, which costs each worker about 30 ms of CPU.
        listen(endpoint, { message, error }) {
            // The caller's endpoint may be a web Worker, which Deno has too.
            if (!("on" in endpoint))
                return web.listen(endpoint, { message, error });
            const emitter = endpoint;
            emitter.on("message", message);
            if (!error)
                return () => emitter.off("message", message);
            const on_message_error = (value) => error(as_error(value, "could not deserialize endpoint message"));
            const on_error = (value) => error(as_error(value, "worker failed"));
            emitter.on("messageerror", on_message_error);
            emitter.on("error", on_error);
            return () => {
                emitter.off("message", message);
                emitter.off("messageerror", on_message_error);
                emitter.off("error", on_error);
            };
        },
    };
}
const { process } = globalThis;
export const platform = process?.getBuiltinModule ? node(process) : web;
