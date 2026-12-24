// SPDX-License-Identifier: MIT

// Starts the machine's CPU workers, from worker.js next to this module. Only
// the page imports this module and the worker never does: bundlers that
// follow new Worker(new URL(…, import.meta.url)), like Vite, would otherwise
// find the worker's URL inside the bundled worker and emit it a second time.

import { listen_endpoint, post_endpoint, type Endpoint } from "../internal/endpoint.ts";
import { getBuiltinModule } from "./platform.ts";

export interface WorkerHandle {
  post(message: unknown, transfer?: Transferable[]): void;
  terminate(): Promise<void>;
  /**
   * Terminates the worker, and resolves once none of its code can run any
   * more: at once in Node and Firefox, and after 2 s in Chromium if the worker
   * is busy. WebKit cannot stop a loop in Wasm, so there this may never resolve.
   */
  end(): Promise<void>;
}

export interface WorkerHandlers {
  on_message(message: unknown): void;
  on_error(error: Error): void;
}

function worker_handle(
  endpoint: Endpoint,
  terminate: () => void | Promise<unknown>,
  ended: () => Promise<unknown>,
  handlers: WorkerHandlers,
): WorkerHandle {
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
    // Node still delivers what the worker posted before it ends.
    async end() {
      await terminate();
      await ended();
      stop_listening();
    },
  };
}

/** A web worker's first message, once it listens. The page's half keeps it. */
export interface StartedMessage {
  type: "started";
  /**
   * A web lock that the worker holds until it ends, which is the only way for
   * the page to learn of that. Null if the page may not use locks.
   */
  lock: string | null;
}

/**
 * Holds what is posted to a web worker until the worker has started.
 *
 * WebKit never frees a message to a worker that is terminated before it starts,
 * nor the memory in it. A machine closed while its pool fills would keep 4 GiB
 * of the address space WebKit gives a page, for as long as the page is open.
 */
export function hold_until_started(
  worker: Worker,
  { on_message, on_error }: WorkerHandlers,
): WorkerHandle {
  let waiting: Parameters<WorkerHandle["post"]>[] | null = [];
  let lock: string | null = null;
  const ended = () =>
    lock === null ? new Promise<never>(() => {}) : navigator.locks.request(lock, () => {});
  const handle = worker_handle(worker, () => worker.terminate(), ended, {
    on_message(message) {
      if (!waiting) return on_message(message);
      ({ lock } = message as StartedMessage);
      const messages = waiting;
      waiting = null;
      for (const [message, transfer] of messages) handle.post(message, transfer);
    },
    on_error,
  });
  return {
    post(message, transfer) {
      if (waiting) waiting.push([message, transfer]);
      else handle.post(message, transfer);
    },
    terminate: () => handle.terminate(),
    end: () => handle.end(),
  };
}

function spawn_web_worker(name: string, handlers: WorkerHandlers): WorkerHandle {
  const worker = new Worker(new URL("./worker.js", import.meta.url), {
    type: "module",
    name,
  });
  return hold_until_started(worker, handlers);
}

function spawn_node_worker(name: string, handlers: WorkerHandlers): WorkerHandle {
  const { Worker } = getBuiltinModule!("node:worker_threads");
  const worker = new Worker(new URL("./worker.js", import.meta.url), {
    name,
  });
  // Node's terminate() resolves once the thread has ended.
  return worker_handle(
    worker,
    () => worker.terminate(),
    async () => {},
    handlers,
  );
}

/** Replaceable, so tests can boot a machine on mocked workers. */
export const spawner = {
  spawn_worker: getBuiltinModule ? spawn_node_worker : spawn_web_worker,
};
