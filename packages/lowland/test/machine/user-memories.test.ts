import assert from "node:assert/strict";
import test from "node:test";
import { UserMemories } from "../../src/machine/user-memories.ts";

const PAGE = 65536;
const shared = (pages: number) =>
  new WebAssembly.Memory({ initial: pages, maximum: 16, shared: true });
const request = { handle: 1, address: 16, buffer: 1024, length: 4, write: false, done: 512 };

test("a copy waits for the message that brings its memory", async () => {
  const memories = new UserMemories();
  const kernel = shared(1);
  const user = shared(1);
  new Uint8Array(user.buffer).set([1, 2, 3, 4], 16);
  const copied = memories.copy(kernel, request);
  assert.equal(new Int32Array(kernel.buffer)[128], 0);
  memories.share(1, user);
  await copied;
  assert.deepEqual([...new Uint8Array(kernel.buffer).slice(1024, 1028)], [1, 2, 3, 4]);
  assert.equal(new Int32Array(kernel.buffer)[128], 5);
});

test("a copy stops at the end of the user memory, also after it grew", async () => {
  const memories = new UserMemories();
  const kernel = shared(1);
  const user = shared(1);
  memories.share(1, user);
  const done = () => new Int32Array(kernel.buffer)[128];
  await memories.copy(kernel, { ...request, address: PAGE - 2 });
  assert.equal(done(), 3);
  await memories.copy(kernel, { ...request, address: 5 * PAGE });
  assert.equal(done(), 1);
  user.grow(1);
  await memories.copy(kernel, { ...request, address: PAGE - 2, write: true });
  assert.equal(done(), 5);
});
