// SPDX-License-Identifier: MIT
// Runs hot.mjs in Workers, each of which optimizes its functions for itself.
// Prints what those print that nothing stops.
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";
import { Worker } from "node:worker_threads";

const start = (options) => new Worker(new URL("hot.mjs", import.meta.url), options);
const finish = async (worker) => {
  const [code] = await once(worker, "exit");
  if (code !== 0) throw new Error(`a Worker exited with ${code}`);
};

const stopped = [start({ stdout: true }), start({ stdout: true })];
const running = [start(), start()].map(finish);
// By now they have optimized some functions, and are optimizing others.
await setTimeout(1000);
await Promise.all(stopped.map((worker) => worker.terminate()));
await Promise.all(running);
// This one's functions get slots that the others had.
await finish(start());
