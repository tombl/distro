// Runs chunk.c in Node, as a process on Linux on WebAssembly would run: `weval
// chunk` gets the memory of the instance that then loads what it returns.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [weval, linked] = process.argv.slice(2);
execFileSync(weval, ["prepare", "-i", linked, "-o", "program.wasm"]);

let traces = [];
let failing = false;
const program = new WebAssembly.Module(readFileSync("program.wasm"));
const memory = new WebAssembly.Memory({ initial: 4, maximum: 16, shared: true });
const table = new WebAssembly.Table({ initial: 64, element: "anyfunc" });
const env = { memory, __indirect_function_table: table };
const host = {
  trace(value) {
    if (failing) throw new Error("trace");
    traces.push(value);
  },
};
const { exports } = new WebAssembly.Instance(program, { env, host });

exports.request();
writeFileSync("memory.bin", new Uint8Array(memory.buffer));
execFileSync(
  weval,
  ["chunk", "-i", linked, "--memory", "memory.bin", "-o", "chunk.wasm", "--addresses", "addresses"],
  { stdio: "inherit" },
);
const addresses = new Uint32Array(new Uint8Array(readFileSync("addresses")).buffer);
assert.equal(addresses.length, 1);

const chunk = new WebAssembly.Module(readFileSync("chunk.wasm"));
assert.deepEqual(WebAssembly.Module.exports(chunk), []);
const base = table.grow(addresses.length);
const __table_base = new WebAssembly.Global({ value: "i32" }, base);
new WebAssembly.Instance(chunk, { env: { ...env, __table_base } });
new Uint32Array(memory.buffer)[addresses[0] / 4] = base;

for (const fast of [0, 1]) {
  const before = exports.traced();
  traces = [];
  assert.equal(exports.run(4, fast), 12);
  assert.deepEqual(traces, [3, 6, 9, 12]);
  assert.equal(exports.traced(), before + 30);
}

// It read the program that it was specialized on, not the one it is given.
assert.equal(table.get(base)(0, 2), 6);

failing = true;
assert.throws(() => exports.run(1, 1), /trace/);
console.log("ok");
