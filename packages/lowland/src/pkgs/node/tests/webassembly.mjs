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

// Many values, of which few are live at once. A hundred times, this function
// loads 600 words and may then leave for a block after all of the loads, which
// adds these up. A local for each word would be more than hosts accept.
{
  const sections = [];
  const leb = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...leb(n >>> 7)]);
  const section = (id, bytes) => sections.push([id, ...leb(bytes.length), ...bytes]);
  const times = 100;
  const count = 600;
  const body = [1, ...leb(count), 0x7f]; // (local i32 ...)
  for (let i = 0; i < times; i++) body.push(0x02, 0x40); // block
  for (let i = 0; i < times; i++) {
    for (let j = 0; j < count; j++) {
      // (local.set (1 + j) (i32.load offset=... (i32.const 0)))
      body.push(0x41, 0, 0x28, 2, ...leb(4 * (i * count + j)), 0x21, ...leb(1 + j));
    }
    body.push(0x20, 0, 0x41, ...leb(i), 0x46, 0x0d, ...leb(i)); // (br_if $i (i32.eq ...))
  }
  body.push(0x41, 0, 0x0f); // (return (i32.const 0))
  for (let i = 0; i < times; i++) {
    body.push(0x0b, 0x41, 0); // end, (i32.const 0)
    for (let j = 0; j < count; j++) body.push(0x20, ...leb(1 + j), 0x6a); // i32.add
    body.push(0x0f); // return
  }
  body.push(0x00, 0x0b);
  section(1, [1, 0x60, 1, 0x7f, 1, 0x7f]);
  section(3, [1, 0]);
  section(5, [1, 0, 4]);
  section(7, [2, 1, 0x66, 0, 0, 1, 0x6d, 2, 0]);
  section(10, [1, ...leb(body.length), ...body]);
  const bytes = Uint8Array.from([[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0], ...sections].flat());
  const { f, m } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  const words = new Int32Array(m.buffer).map((_, i) => i * i);
  new Int32Array(m.buffer).set(words);
  for (const i of [0, 40, 63]) {
    const wanted = words.slice(i * count, (i + 1) * count).reduce((a, b) => (a + b) | 0, 0);
    assert.equal(f(i), wanted);
  }
  assert.equal(f(63 + times), 0);
}

// (module
//   (func (export "i32_f32_s") (param f32) (result i32) (i32.trunc_f32_s (local.get 0)))
//   (func (export "i32_f32_u") (param f32) (result i32) (i32.trunc_f32_u (local.get 0)))
//   (func (export "i32_f64_s") (param f64) (result i32) (i32.trunc_f64_s (local.get 0)))
//   (func (export "i32_f64_u") (param f64) (result i32) (i32.trunc_f64_u (local.get 0))))
const truncate = new WebAssembly.Instance(
  new WebAssembly.Module(
    Buffer.from(
      "AGFzbQEAAAABCwJgAX0Bf2ABfAF/AwUEAAABAQcxBAlpMzJfZjMyX3MAAAlpMzJfZjMyX3UAAQlpMzJfZjY0" +
        "X3MAAglpMzJfZjY0X3UAAwoZBAUAIACoCwUAIACpCwUAIACqCwUAIACrCw==",
      "base64",
    ),
  ),
).exports;
// The last number in the range and the first one above it. An f32 can't hold the
// largest integers, which round up to the latter.
for (const [name, last, above] of [
  ["i32_f32_s", 2147483520, 2147483648],
  ["i32_f32_u", 4294967040, 4294967296],
  ["i32_f64_s", 2147483647.5, 2147483648],
  ["i32_f64_u", 4294967295.5, 4294967296],
]) {
  assert.equal(truncate[name](last), last | 0);
  assert.throws(() => truncate[name](above), WebAssembly.RuntimeError, `${name}(${above})`);
}

// A Worker compiles the functions of a module that it gets for itself.
const worker = new Worker(
  `const { parentPort, workerData } = require("node:worker_threads");
  const env = { twice: (x) => 2 * x + 1 };
  const { sum } = new WebAssembly.Instance(workerData, { env }).exports;
  parentPort.postMessage(sum(0, 16));`,
  { eval: true, workerData: module },
);
const exited = once(worker, "exit");
assert.deepEqual(await once(worker, "message"), [1]);
await exited;
// The Worker's functions are gone, and this thread's aren't.
assert.equal(sum(0, 16), 20);

// work() adds up mix(i) for each i below $end that it is the first to take
// from the counter at 0. Then it adds that to the sum at 8, under the lock at 4.
// (module
//   (import "env" "memory" (memory 1 16 shared))
//   (import "env" "note" (func $note (param i32)))
//   (func $mix (param $x i32) (result i32)
//     (i32.rem_u (i32.add (i32.mul (local.get $x) (i32.const 31)) (i32.const 7)) (i32.const 1009)))
//   (func (export "work") (param $end i32) (result i32) (local $i i32) (local $sum i32) (local $n i32)
//     (block $done (loop $next
//       (br_if $done (i32.ge_u (local.tee $i (i32.atomic.rmw.add (i32.const 0) (i32.const 1))) (local.get $end)))
//       (local.set $sum (i32.add (local.get $sum) (call $mix (local.get $i))))
//       (local.set $n (i32.add (local.get $n) (i32.const 1)))
//       (br $next)))
//     (block $locked (loop $try
//       (br_if $locked (i32.eqz (i32.atomic.rmw.cmpxchg (i32.const 4) (i32.const 0) (i32.const 1))))
//       (drop (memory.atomic.wait32 (i32.const 4) (i32.const 1) (i64.const -1)))
//       (br $try)))
//     (i32.store (i32.const 8) (i32.add (i32.load (i32.const 8)) (local.get $sum)))
//     (i32.atomic.store (i32.const 4) (i32.const 0))
//     (drop (memory.atomic.notify (i32.const 4) (i32.const 1)))
//     (call $note (local.get $n))
//     (local.get $n))
//   (func $spin (param $at i32) (param $value i32) (local $tries i32)
//     (loop $next
//       (br_if $next (i32.and
//         (i32.ne (i32.atomic.load (local.get $at)) (local.get $value))
//         (i32.lt_u (local.tee $tries (i32.add (local.get $tries) (i32.const 1))) (i32.const 100000000))))))
//   (func (export "take_turns") (param $turn i32)
//     (drop (i32.atomic.rmw.add (i32.const 12) (i32.const 1)))
//     (call $spin (i32.const 12) (i32.const 2))
//     (call $spin (i32.const 16) (local.get $turn))
//     (call $note (call $mix (i32.const 1)))
//     (i32.atomic.store (i32.const 16) (i32.const 1))))
const threaded = await WebAssembly.compile(
  Buffer.from(
    "AGFzbQEAAAABDwNgAX8AYAF/AX9gAn9/AAIbAgNlbnYGbWVtb3J5AgMBEANlbnYEbm90ZQAAAwUEAQIAAQcVAgp0" +
      "YWtlX3R1cm5zAAMEd29yawAECscBBA4AIABBH2xBB2pB8QdwCyABAX8DQCAA/hACACABRyACQQFqIgJBgMLXL0lx" +
      "DQALCyUAQQxBAf4eAgAaQQxBAhACQRAgABACQQEQARAAQRBBAf4XAgALbwEDfwJAA0BBAEEB/h4CACIBIABPDQEg" +
      "AiABEAFqIQIgA0EBaiEDDAALCwJAA0BBBEEAQQH+SAIARQ0BQQRBAUJ//gECABoMAAsLQQhBCCgCACACajYCAEEE" +
      "QQD+FwIAQQRBAf4AAgAaIAMQACADCw==",
    "base64",
  ),
);

// V8 compiles calls of Math.sin() specially, until an instance imports something
// else. What a Worker imports doesn't tell V8 what this thread did.
// (module
//   (import "env" "f" (func $f (param f64) (result f64)))
//   (func (export "call") (param f64) (result f64) (call $f (local.get 0))))
const importing = await WebAssembly.compile(
  Buffer.from("AGFzbQEAAAABBgFgAXwBfAIJAQNlbnYBZgAAAwIBAAcIAQRjYWxsAAEKCAEGACAAEAAL", "base64"),
);
const callWith = (f) => new WebAssembly.Instance(importing, { env: { f } }).exports.call(1);
assert.equal(callWith(Math.sin), Math.sin(1));
const other = new Worker(
  `const { parentPort, workerData } = require("node:worker_threads");
  const env = { f: (x) => x + 1 };
  parentPort.postMessage(new WebAssembly.Instance(workerData, { env }).exports.call(1));`,
  { eval: true, workerData: importing },
);
assert.deepEqual(await once(other, "message"), [2]);
assert.equal(
  callWith((x) => 42 * x),
  42,
);
assert.equal(callWith(Math.sin), Math.sin(1));

// Two threads that run at the same time and don't enter the kernel call the same
// functions for the first time, one after the other.
const turns = new WebAssembly.Memory({ initial: 1, maximum: 16, shared: true });
const second = new Worker(
  `const { parentPort, workerData } = require("node:worker_threads");
  const { memory, module } = workerData;
  let noted;
  const env = { memory, note: (x) => (noted = x) };
  const { take_turns } = new WebAssembly.Instance(module, { env }).exports;
  parentPort.postMessage("ready");
  take_turns(1);
  parentPort.postMessage(noted);`,
  { eval: true, workerData: { memory: turns, module: threaded } },
);
let noted;
const env = { memory: turns, note: (x) => (noted = x) };
const { take_turns } = new WebAssembly.Instance(threaded, { env }).exports;
await once(second, "message");
const answer = once(second, "message");
take_turns(0);
assert.equal(noted, 38);
assert.deepEqual(await answer, [38]);

const shared = new WebAssembly.Memory({ initial: 1, maximum: 16, shared: true });
const end = 300000;
const counts = await Promise.all(
  Array.from({ length: 4 }, async () => {
    const worker = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
      const { memory, module, end } = workerData;
      let noted;
      const env = { memory, note: (count) => (noted = count) };
      const { work } = new WebAssembly.Instance(module, { env }).exports;
      parentPort.postMessage([work(end), noted]);`,
      { eval: true, workerData: { memory: shared, module: threaded, end } },
    );
    const [[count, noted]] = await once(worker, "message");
    assert.equal(count, noted);
    return count;
  }),
);
assert.equal(
  counts.reduce((a, b) => a + b),
  end,
);
let mixed = 0;
for (let i = 0; i < end; i++) mixed += (31 * i + 7) % 1009;
assert.equal(new Int32Array(shared.buffer)[2], mixed);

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
