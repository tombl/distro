// SPDX-License-Identifier: MIT
import { assert } from "../internal/assert.js";
/** Whether a browser is WebKit older than Safari 27.3, the first with the fix. */
export function webkit_lacks_memory_fix(user_agent) {
    // Chromium names AppleWebKit too, but every browser on iOS is WebKit.
    if (!user_agent.includes("AppleWebKit/") || /Chrom(e|ium)\//.test(user_agent))
        return false;
    // Some iOS browsers and web views leave out the version, so assume the bug.
    const version = /\bVersion\/(\d+)(?:\.(\d+))?/.exec(user_agent);
    if (!version)
        return true;
    const major = Number(version[1]);
    const minor = Number(version[2] ?? 0);
    return major < 27 || (major === 27 && minor < 3);
}
const web = {
    async load_wasm(url) {
        const response = await fetch(url);
        // native code caching is only supported with the *Streaming functions, so use it:
        const module = await WebAssembly.compileStreaming(response.clone());
        const bytes = new Uint8Array(await response.arrayBuffer());
        return { bytes, module };
    },
    worker_endpoint() {
        return self;
    },
    quit() {
        self.close();
    },
    memories_must_outlive_instances: webkit_lacks_memory_fix(globalThis.navigator?.userAgent ?? ""),
};
function node(getBuiltinModule, process) {
    const { readFile } = getBuiltinModule("node:fs/promises");
    const { parentPort } = getBuiltinModule("node:worker_threads");
    return {
        async load_wasm(url) {
            const bytes = await readFile(url);
            return { bytes, module: await WebAssembly.compile(bytes) };
        },
        worker_endpoint() {
            assert(parentPort, "not in a worker");
            return parentPort;
        },
        quit() {
            process.exit(0);
        },
        memories_must_outlive_instances: false,
    };
}
const process = globalThis.process;
/** Node's builtins, when the machine runs on Node (or Deno). */
export const getBuiltinModule = process?.getBuiltinModule;
export const platform = getBuiltinModule && process ? node(getBuiltinModule, process) : web;
