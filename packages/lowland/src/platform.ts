// SPDX-License-Identifier: MIT

/*
 * The only file that knows whether it runs in a browser or in Node. Each entry
 * of `Platform` is something both can do, under one name. It is chosen once,
 * by whether `process.getBuiltinModule` exists, so a bundler for the web sees
 * no import of a Node module.
 */

interface EventEndpoint {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "messageerror", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "messageerror", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  start?(): void;
}

interface EmitterEndpoint {
  // Node's type for what can be transferred differs from the web's.
  // oxlint-disable-next-line typescript/no-explicit-any
  postMessage(message: unknown, transfer?: any[]): void;
  on(type: "message", listener: (message: unknown) => void): void;
  on(type: "messageerror" | "error", listener: (error: Error) => void): void;
  off(type: "message", listener: (message: unknown) => void): void;
  off(type: "messageerror" | "error", listener: (error: Error) => void): void;
  start?(): void;
}

/** A browser Worker, MessagePort, or Node worker used for bidirectional messages. */
export type Endpoint = EventEndpoint | EmitterEndpoint;

export type WorkerEndpoint = Endpoint & { terminate(): void | Promise<unknown> };

export interface EndpointHandlers {
  message(message: unknown): void;
  error?(error: Error): void;
}

interface Platform {
  read(url: URL): Promise<Uint8Array<ArrayBuffer>>;
  read_wasm(url: URL): Promise<{ bytes: Uint8Array<ArrayBuffer>; module: WebAssembly.Module }>;
  /** Starts machine/worker.ts. */
  spawn_worker(name: string): WorkerEndpoint;
  /** In a worker, the endpoint to the thread that started it. */
  readonly parent: Endpoint | null;
  /** Ends this worker. Messages posted after this may not arrive. */
  exit(): void;
  /**
   * In a worker, runs `then` once this worker holds `lock`, which it does until
   * it ends. Only a web page needs it, see `end_worker`.
   */
  hold(lock: string, then: () => void): void;
  /**
   * Terminates a worker that holds `lock`, whatever it runs, and resolves once
   * none of its code can run any more: at once in Node and Firefox, and after
   * 2 s in Chromium if the worker is busy. WebKit cannot stop a loop in Wasm
   * (https://bugs.webkit.org/show_bug.cgi?id=328618), so there this may never
   * resolve.
   */
  end_worker(worker: WorkerEndpoint, lock: string): Promise<void>;
  /** Returns a function that stops listening. */
  listen(endpoint: Endpoint, handlers: EndpointHandlers): () => void;
  /** Whether machine/webkit-memories.ts has a crash to work around. */
  readonly growth_can_crash: boolean;
  /** Whether performance.timeOrigin follows the wall clock instead of staying fixed. */
  readonly time_origin_moves: boolean;
}

const as_error = (value: unknown, fallback: string) =>
  value instanceof Error ? value : new Error(fallback);

async function fetch_ok(url: URL): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`failed to load ${url}: ${response.status}`);
  return response;
}

function is_webkit(user_agent: string): boolean {
  // Chromium names AppleWebKit too. Every other browser that does is WebKit.
  return user_agent.includes("AppleWebKit/") && !/Chrom(e|ium)\//.test(user_agent);
}

/** Whether a browser is WebKit older than Safari 27.3, or WebKit of an unknown version. */
export function is_webkit_before_27_3(user_agent: string): boolean {
  if (!is_webkit(user_agent)) return false;
  // Some iOS browsers, web views and pages installed on the home screen leave
  // out the version, so they count as older even on 27.3 and later.
  const [, major, minor] = /\bVersion\/(\d+)\.(\d+)/.exec(user_agent) ?? [];
  return !(Number(major) > 27 || (Number(major) === 27 && Number(minor) >= 3));
}

const user_agent = globalThis.navigator?.userAgent ?? "";

const web: Platform = {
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
  parent: globalThis as unknown as EventEndpoint,
  exit() {
    self.close();
  },
  hold(lock, then) {
    // An error thrown in a microtask reaches the page, unlike a rejection.
    const run = () => queueMicrotask(then);
    navigator.locks
      .request(lock, () => {
        run();
        return new Promise(() => {});
      })
      // Browsers refuse locks to a page whose user blocks cookies, for one.
      .catch(run);
  },
  async end_worker(worker, lock) {
    void worker.terminate();
    // The only sign a page gets that a terminated worker has stopped. A page
    // that may not use locks waits for ever.
    await navigator.locks.request(lock, () => {}).catch(() => new Promise(() => {}));
  },
  listen(endpoint, { message, error }) {
    const target = endpoint as EventEndpoint;
    const on_message = (event: MessageEvent) => message(event.data);
    target.addEventListener("message", on_message);
    if (!error) return () => target.removeEventListener("message", on_message);

    const on_message_error = () => error(new Error("could not deserialize endpoint message"));
    const on_error = (event: ErrorEvent) => {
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
  growth_can_crash: is_webkit_before_27_3(user_agent),
  time_origin_moves: is_webkit(user_agent),
};

// The parts of Node used here, typed by hand so that the types of a library
// for the web do not depend on @types/node.
interface NodeProcess {
  getBuiltinModule(id: "node:fs/promises"): {
    readFile(path: URL): Promise<Uint8Array<ArrayBuffer>>;
  };
  getBuiltinModule(id: "node:worker_threads"): {
    Worker: new (
      filename: URL,
      options: { name: string },
    ) => EmitterEndpoint & { terminate(): Promise<number> };
    parentPort: EmitterEndpoint | null;
  };
  exit(code: number): never;
}

function node(process: NodeProcess): Platform {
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
    hold(_lock, then) {
      then();
    },
    async end_worker(worker) {
      await worker.terminate();
    },
    // Node's MessagePort is an EventTarget too, but that side loads undici on
    // first use, which costs each worker about 30 ms of CPU.
    listen(endpoint, { message, error }) {
      // The caller's endpoint may be a web Worker, which Deno has too.
      if (!("on" in endpoint)) return web.listen(endpoint, { message, error });
      const emitter = endpoint as EmitterEndpoint;
      emitter.on("message", message);
      if (!error) return () => emitter.off("message", message);

      const on_message_error = (value: Error) =>
        error(as_error(value, "could not deserialize endpoint message"));
      const on_error = (value: Error) => error(as_error(value, "worker failed"));
      emitter.on("messageerror", on_message_error);
      emitter.on("error", on_error);
      return () => {
        emitter.off("message", message);
        emitter.off("messageerror", on_message_error);
        emitter.off("error", on_error);
      };
    },
    growth_can_crash: false,
    time_origin_moves: false,
  };
}

const { process } = globalThis as { process?: NodeProcess };

export const platform: Platform = process?.getBuiltinModule ? node(process) : web;
