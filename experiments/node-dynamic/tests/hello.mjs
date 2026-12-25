// usage: node hello.mjs ./hello.node
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { Worker, isMainThread, workerData } from "node:worker_threads";

const path = isMainThread ? resolve(process.argv[2]) : workerData;
const module = { exports: {} };
process.dlopen(module, path);
const hello = module.exports;
assert.equal(hello.add(2, 40.5), 42.5);
assert.throws(() => hello.add("2", 1), { name: "TypeError", message: "add() takes two numbers" });
assert.equal(hello.call((text) => text.toUpperCase()), "FROM THE ADDON");
assert.throws(() => hello.call(() => { throw new RangeError("through C"); }), RangeError);
assert.equal(await hello.sum(), 500500);
assert.equal(createRequire(import.meta.url)(path).add(1, 2), 3);
if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url), { workerData: path });
  await new Promise((done, fail) => worker.on("error", fail).on("exit", (code) => (code ? fail(code) : done())));
  console.log(`${process.arch} ${process.version}: the addon works, also in a worker`);
}
