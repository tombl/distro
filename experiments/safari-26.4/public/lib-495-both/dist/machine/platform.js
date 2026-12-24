// SPDX-License-Identifier: MIT
import { assert } from "../internal/assert.js";
export function is_webkit(user_agent) {
    // Chromium names AppleWebKit too, but every browser on iOS is WebKit.
    return user_agent.includes("AppleWebKit/") && !/Chrom(e|ium)\//.test(user_agent);
}
/** Whether a browser is WebKit older than Safari 27.3, the first with the fix. */
export function webkit_lacks_memory_fix(user_agent) {
    if (!is_webkit(user_agent))
        return false;
    // Some iOS browsers and web views leave out the version, so assume the bug.
    const version = /\bVersion\/(\d+)(?:\.(\d+))?/.exec(user_agent);
    if (!version)
        return true;
    const major = Number(version[1]);
    const minor = Number(version[2] ?? 0);
    return major < 27 || (major === 27 && minor < 3);
}
const user_agent = globalThis.navigator?.userAgent ?? "";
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
    // Browsers cap the address space a page reserves, and WebKit, which
    // reserves the whole maximum of every shared memory, fits only 15 memories
    // of 4 GiB, the maximum of most programs, into it, kernel included. WebKit
    // collects dead memories promptly, so this caps the memories a reused
    // worker pins by taking a long-lived thread before it collects them.
    held_memory_limit: { memories: 8, bytes: 256 * 2 ** 20 },
    // A burst of spawns reuses its spares within milliseconds.
    spare_memory_idle_ms: 1000,
    memories_must_outlive_instances: webkit_lacks_memory_fix(user_agent),
    sleep_stops_collector: is_webkit(user_agent),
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
        // Address space is plentiful outside a browser, but V8 seldom collects
        // an idle worker, so the memories' pages bound the reuse.
        held_memory_limit: { memories: 256, bytes: 512 * 2 ** 20 },
        // Dropping a spare would free nothing until V8 collects it.
        spare_memory_idle_ms: Infinity,
        memories_must_outlive_instances: false,
        sleep_stops_collector: false,
    };
}
const process = globalThis.process;
/** Node's builtins, when the machine runs on Node (or Deno). */
export const getBuiltinModule = process?.getBuiltinModule;
export const platform = getBuiltinModule && process ? node(getBuiltinModule, process) : web;
