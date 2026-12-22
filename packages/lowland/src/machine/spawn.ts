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
}

export interface WorkerHandlers {
  on_message(message: unknown): void;
  on_error(error: Error): void;
}

function worker_handle(
  endpoint: Endpoint,
  terminate: () => void | Promise<unknown>,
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
  };
}

function spawn_web_worker(name: string, handlers: WorkerHandlers): WorkerHandle {
  const worker = new Worker(new URL("./worker.js", import.meta.url), {
    type: "module",
    name,
  });
  return worker_handle(worker, () => worker.terminate(), handlers);
}

function spawn_node_worker(name: string, handlers: WorkerHandlers): WorkerHandle {
  const { Worker } = getBuiltinModule!("node:worker_threads");
  const worker = new Worker(new URL("./worker.js", import.meta.url), {
    name,
  });
  return worker_handle(worker, () => worker.terminate(), handlers);
}

/** Replaceable, so tests can boot a machine on mocked workers. */
export const spawner = {
  spawn_worker: getBuiltinModule ? spawn_node_worker : spawn_web_worker,
};
