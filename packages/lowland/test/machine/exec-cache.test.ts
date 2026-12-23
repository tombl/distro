import assert from "node:assert/strict";
import test from "node:test";
import { exec_cache_args, ExecModules } from "../../src/machine/exec-cache.ts";

const module = new WebAssembly.Module(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

test("the page stores, hands out and drops images by handle", () => {
  const modules = new ExecModules();
  modules.put(1, module);
  assert.equal(modules.take(1), module);
  assert.equal(modules.take(1), module, "a take leaves the image for the next hit");
  assert.throws(() => modules.put(1, module), /reused/);
  modules.drop(1);
  assert.equal(modules.size, 0);
  assert.throws(() => modules.take(1), /missing/);
  modules.put(2, module);
  modules.clear();
  assert.equal(modules.size, 0);
});

test("cache options become kernel arguments", () => {
  assert.deepEqual(exec_cache_args(undefined), []);
  assert.deepEqual(exec_cache_args(false), ["wasm_exec_cache.max_entries=0"]);
  assert.deepEqual(exec_cache_args({ maxEntries: 2, maxBytes: 1024, idleTimeoutMs: 1500 }), [
    "wasm_exec_cache.max_entries=2",
    "wasm_exec_cache.max_bytes=1024",
    "wasm_exec_cache.idle_ms=1500",
  ]);
  // No timeout, and bounds past what the kernel counts.
  assert.deepEqual(exec_cache_args({ maxBytes: 2 ** 40, idleTimeoutMs: Infinity }), [
    `wasm_exec_cache.max_bytes=${2 ** 32 - 1}`,
    "wasm_exec_cache.idle_ms=0",
  ]);
  assert.throws(() => exec_cache_args({ maxEntries: 1.5 }), /maxEntries/);
  assert.throws(() => exec_cache_args({ idleTimeoutMs: 0 }), /idleTimeoutMs/);
});
