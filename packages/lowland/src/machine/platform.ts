// SPDX-License-Identifier: MIT

// The seam between web APIs (browsers) and node builtins (node, deno).
// Selected at runtime by the presence of process.getBuiltinModule, so bundlers
// only ever see the web path and never try to resolve node builtins.

import type { EmitterEndpoint, Endpoint } from "./endpoint.ts";
import { assert } from "./util.ts";

interface Platform {
  load_wasm(url: URL): Promise<{
    bytes: Uint8Array<ArrayBuffer>;
    module: WebAssembly.Module;
  }>;
  worker_endpoint(): Endpoint;
  quit(): void;
  /**
   * How many user memories, and how many bytes of them, the workers waiting
   * for a thread may hold before the engine collects them. Each keeps its
   * pages and its reservation of address space.
   */
  held_memory_limit: { memories: number; bytes: number };
}

const web: Platform = {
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
};

// Hand-written types for the slices of the node builtins we use, so that
// @types/node doesn't leak into a web-first package.
interface NodeWorker extends EmitterEndpoint {
  terminate(): Promise<number>;
}

interface GetBuiltinModule {
  (id: "node:fs/promises"): {
    readFile(path: URL): Promise<Uint8Array<ArrayBuffer>>;
  };
  (id: "node:worker_threads"): {
    Worker: new (filename: URL, options: { name: string }) => NodeWorker;
    parentPort: Endpoint | null;
  };
}

interface NodeProcess {
  getBuiltinModule?: GetBuiltinModule;
  exit(code: number): never;
}

function node(getBuiltinModule: GetBuiltinModule, process: NodeProcess): Platform {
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
  };
}

const process = (globalThis as { process?: NodeProcess }).process;

/** Node's builtins, when the machine runs on Node (or Deno). */
export const getBuiltinModule = process?.getBuiltinModule;

export const platform: Platform =
  getBuiltinModule && process ? node(getBuiltinModule, process) : web;
