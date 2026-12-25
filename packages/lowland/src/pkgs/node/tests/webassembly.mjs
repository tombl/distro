// SPDX-License-Identifier: MIT
// Exits with an error if WebAssembly doesn't work inside of Node.

import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { Worker } from "node:worker_threads";

// (module
//   (import "env" "twice" (func $twice (param i32) (result i32)))
//   (memory (export "memory") 1)
//   (func (export "sum") (param $at i32) (param $end i32) (result i32) (local $sum i32)
//     (loop $next
//       (local.set $sum (i32.add (local.get $sum) (i32.load (local.get $at))))
//       (br_if $next (i32.lt_u (local.tee $at (i32.add (local.get $at) (i32.const 4)))
//                              (local.get $end))))
//     (call $twice (local.get $sum))))
const module = await WebAssembly.compile(
  Buffer.from(
    "AGFzbQEAAAABDAJgAX8Bf2ACf38BfwINAQNlbnYFdHdpY2UAAAMCAQEFAwEAAQcQAgZtZW1vcnkCAANzdW0A" +
      "AQojASEBAX8DQCACIAAoAgBqIQIgAEEEaiIAIAFJDQALIAIQAAs=",
    "base64",
  ),
);

const twice = (x) => {
  if (x === 13) throw new RangeError("unlucky");
  return 2 * x;
};
const { sum, memory } = new WebAssembly.Instance(module, { env: { twice } }).exports;
const words = new Int32Array(memory.buffer);
words.set([1, 2, 3, 4, 13]);
assert.equal(sum(0, 16), 20);
assert.throws(() => sum(16, 20), RangeError);
assert.throws(() => sum(0, 65540), WebAssembly.RuntimeError);
memory.grow(1);
assert.equal(sum(65536, 65540), 0);

// Threads share the module and what has been compiled of it.
const worker = new Worker(
  `const { parentPort, workerData } = require("node:worker_threads");
  const env = { twice: (x) => 2 * x + 1 };
  const { sum } = new WebAssembly.Instance(workerData, { env }).exports;
  parentPort.postMessage(sum(0, 16));`,
  { eval: true, workerData: module },
);
assert.deepEqual(await once(worker, "message"), [1]);
await once(worker, "exit");

// fetch() parses HTTP with a WebAssembly module.
const server = http.createServer(async (request, response) => {
  let length = 0;
  for await (const chunk of request) length += chunk.length;
  response.setHeader("x-length", length);
  response.end("x".repeat(100000));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}/`;
await Promise.all(
  [0, 1, 50000].map(async (length) => {
    const response = await fetch(url, { method: "POST", body: "y".repeat(length) });
    assert.equal(response.headers.get("x-length"), String(length));
    assert.equal((await response.text()).length, 100000);
  }),
);
server.closeAllConnections();
server.close();
