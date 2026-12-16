// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { create_setup_counter, setup_received, setup_sent, wait_for_setups } from "../src/setup.ts";

test("a worker with no spawned workers awaiting setup closes at once", () => {
  const counter = create_setup_counter();
  setup_sent(counter);
  setup_sent(counter);
  setup_received(counter);
  setup_received(counter);

  const start = performance.now();
  assert.equal(wait_for_setups(counter, 10_000), 0);
  assert.ok(performance.now() - start < 1_000);
});

test("a closing worker waits until its spawned worker receives setup", async () => {
  const counter = create_setup_counter();
  setup_sent(counter);
  // The receiving side runs in another thread, as a spawned worker does,
  // while this one blocks without turning its event loop.
  const worker = new Worker(
    `
      const { parentPort, workerData } = require("node:worker_threads");
      parentPort.once("message", () => {
        setTimeout(() => {
          Atomics.sub(workerData, 0, 1);
          Atomics.notify(workerData, 0);
        }, 200);
      });
    `,
    { eval: true, workerData: counter },
  );
  try {
    await once(worker, "online");
    worker.postMessage(null);
    const start = performance.now();
    assert.equal(wait_for_setups(counter, 10_000), 0);
    const waited = performance.now() - start;
    assert.ok(waited >= 100 && waited < 5_000, `waited ${waited} ms`);
  } finally {
    await worker.terminate();
  }
});

test("a closing worker stops waiting for a setup that never arrives", () => {
  const counter = create_setup_counter();
  setup_sent(counter);
  setup_sent(counter);
  setup_received(counter);

  const start = performance.now();
  assert.equal(wait_for_setups(counter, 300), 1);
  const waited = performance.now() - start;
  assert.ok(waited >= 300 && waited < 2_000, `waited ${waited} ms`);
});
