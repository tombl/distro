// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { hold_until_started } from "../../src/machine/spawn.ts";

function start() {
  const posted: unknown[][] = [];
  let terminated = false;
  const worker = Object.assign(new EventTarget(), {
    postMessage: (...args: unknown[]) => void posted.push(args),
    terminate: () => void (terminated = true),
  });
  const received: unknown[] = [];
  const handle = hold_until_started(worker as unknown as Worker, {
    on_message: (message) => void received.push(message),
    on_error: assert.fail,
  });
  const say = (data: unknown) => worker.dispatchEvent(new MessageEvent("message", { data }));
  return { handle, posted, received, say, terminated: () => terminated };
}

test("a web worker gets its messages in order once it has started", () => {
  const { handle, posted, received, say } = start();
  const buffer = new ArrayBuffer(1);
  handle.post("first");
  handle.post("second", [buffer]);
  assert.equal(posted.length, 0);

  say({ type: "started", lock: null });
  assert.deepEqual(
    posted.map(([message]) => message),
    ["first", "second"],
  );
  assert.deepEqual(posted[1]![1], [buffer]);
  assert.deepEqual(received, [], "the machine does not see the first message");

  handle.post("third");
  assert.equal(posted[2]![0], "third");
  say("hello");
  assert.deepEqual(received, ["hello"]);
});

// WebKit would never free a message that it did not get, nor the memory in it.
test("a web worker terminated before it starts is sent nothing", async () => {
  const { handle, posted, say, terminated } = start();
  handle.post({ memory: "the kernel's" });
  await handle.terminate();
  assert.equal(terminated(), true);
  say({ type: "started", lock: null });
  handle.post("too late");
  assert.equal(posted.length, 0);
});

test("a web worker has ended once the page gets the lock it held", async (t) => {
  const { handle, say, received, terminated } = start();
  const ended = Promise.withResolvers<void>();
  const requests: string[] = [];
  t.mock.method(navigator.locks, "request", async (name: string) => {
    requests.push(name);
    await ended.promise;
  });
  say({ type: "started", lock: "the worker's" });

  let done = false;
  const end = handle.end().then(() => (done = true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(terminated(), true);
  assert.deepEqual(requests, ["the worker's"]);
  assert.equal(done, false);
  say("posted before the end");
  assert.deepEqual(received, ["posted before the end"]);

  ended.resolve();
  await end;
});
