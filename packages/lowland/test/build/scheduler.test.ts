// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Executor } from "../../src/build/build.ts";
import * as b from "../../src/build/index.ts";

const root = b.tree({ "/bin/sh": b.file("shell", { mode: 0o755 }) });
const step = (name: string) => b.exec({ root, argv: [name] });
const output = { kind: "symlink", target: "done", packs: [] } as const;

test("jobs bounds active steps across branches and identical actions share a slot", async () => {
  const store = b.memoryStore();
  const ran = new Set<string>();
  let active = 0;
  let peak = 0;
  const executor: Executor = {
    identity: "scheduler/1",
    async run({ key }) {
      assert.ok(!ran.has(key));
      ran.add(key);
      peak = Math.max(peak, ++active);
      await setImmediate();
      active--;
      return output;
    },
  };
  const entries = Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => [`/${i}`, step(String(i % 20))]),
  );
  await b.build(b.tree({ "/also": b.tree(entries), ...entries }), { store, executor, jobs: 3 });
  assert.equal(peak, 3);
  assert.equal(active, 0);
  assert.equal(ran.size, 20);
});

test("tagged and default executors run concurrently in the same graph", async () => {
  const tags = ["linux", "x86_64"];
  const native = b.exec({ root, argv: ["native"], requires: tags });
  const graph = b.tree({ "/native": native, "/guest": step("guest") });
  const started: string[] = [];
  const run =
    (where: string): Executor["run"] =>
    async ({ argv }) => {
      assert.equal(argv[0], where);
      started.push(where);
      await setImmediate();
      assert.equal(started.length, 2);
      return output;
    };
  await b.build(graph, {
    store: b.memoryStore(),
    jobs: 2,
    executor: { identity: "guest", run: run("guest") },
    executors: [{ tags, run: run("native") }],
  });
  assert.deepEqual(started.sort(), ["guest", "native"]);
});

test("a tagged failure cancels an active default executor and waits for cleanup", async () => {
  const tags = ["linux"];
  const native = b.exec({ root, argv: ["native"], requires: tags });
  const active = Promise.withResolvers<void>();
  const failure = new Error("native failed");
  let cleaned = false;
  const executor: Executor = {
    identity: "guest",
    async run(_, { signal }) {
      active.resolve();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      assert.equal(signal.reason, failure);
      await setImmediate();
      cleaned = true;
      return output;
    },
  };
  const run = async () => {
    await active.promise;
    throw failure;
  };
  const graph = b.tree({ "/native": native, "/guest": step("guest") });
  await assert.rejects(
    b.build(graph, { store: b.memoryStore(), jobs: 2, executor, executors: [{ tags, run }] }),
    (error) => error === failure,
  );
  assert.ok(cleaned);
});

test("the first failure cancels active siblings, drains cleanup and never starts queued steps", async () => {
  const store = b.memoryStore();
  const failure = new Error("compile failed");
  const started: string[] = [];
  const events: b.BuildEvent[] = [];
  let cleaned = false;
  const executor: Executor = {
    identity: "scheduler/1",
    async run({ key }, { signal, log }) {
      started.push(key);
      if (started.length === 2) throw failure;
      assert.equal(started.length, 1);
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      assert.equal(signal.reason, failure);
      // An executor may take time to unwind, or even return successfully.
      await setImmediate();
      log(new Uint8Array([42]));
      cleaned = true;
      return output;
    },
  };
  const graph = b.tree({ "/a": step("a"), "/b": step("b"), "/c": step("c"), "/d": step("d") });
  await assert.rejects(
    b.build(graph, { store, executor, jobs: 2, onProgress: (event) => events.push(event) }),
    (error) => error === failure,
  );
  assert.ok(cleaned);
  assert.deepEqual(
    events.map((event) => event.type),
    ["start", "start"],
  );
  for (const key of started) assert.equal(await store.getRef(key), undefined);
  const retry = { ...executor, run: async () => output };
  await b.build(graph, { store, executor: retry });
  for (const key of started) assert.ok(await store.getRef(key));
});

test("caller cancellation applies to cold, cached and non-exec builds and isolates concurrent callers", async () => {
  const store = b.memoryStore();
  const controller = new AbortController();
  const reason = new Error("stopped");
  const signal = controller.signal;
  const active = Promise.withResolvers<void>();
  let runs = 0;
  const executor: Executor = {
    identity: "scheduler/1",
    async run(_, context) {
      runs++;
      if (runs === 1) {
        active.resolve();
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        assert.equal(context.signal.reason, reason);
      }
      return output;
    },
  };
  const action = step("a");
  const events: b.BuildEvent[] = [];
  const first = b.build(b.tree({ "/a": action, "/b": step("b") }), {
    store,
    executor,
    signal,
    onProgress: (event) => events.push(event),
  });
  await active.promise;
  const independent = b.build(action, { store, executor });
  controller.abort(reason);
  await assert.rejects(first, (error) => error === reason);
  assert.equal((await independent).target, output.target);
  assert.deepEqual(
    events.map((event) => event.type),
    ["start"],
  );
  for (const artifact of [action, step("cold"), root, b.file("x"), b.symlink("x")]) {
    await assert.rejects(
      b.build(artifact, { store, executor, signal }),
      (error) => error === reason,
    );
  }
  assert.equal(runs, 2);
});

test("abort while writing the result object prevents publishing the action ref", async () => {
  const controller = new AbortController();
  const backing = b.memoryStore();
  let key!: string;
  const store: b.Store = {
    ...backing,
    async put(blob, hash) {
      const actual = await backing.put(blob, hash);
      if (key) controller.abort();
      return actual;
    },
  };
  const executor: Executor = {
    identity: "scheduler/1",
    async run(action) {
      key = action.key;
      return output;
    },
  };
  await assert.rejects(b.build(step("a"), { store, executor, signal: controller.signal }), {
    name: "AbortError",
  });
  assert.ok(key);
  assert.equal(await store.getRef(key), undefined);
});

test("a failed graph aborts a sibling's in-flight source download", async (t) => {
  const downloading = Promise.withResolvers<void>();
  let cancelled = false;
  t.mock.method(globalThis, "fetch", (_url: URL, init: RequestInit) => {
    downloading.resolve();
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => {
        cancelled = true;
        reject(init.signal!.reason);
      });
    });
  });
  const src = b.fetch("https://example.invalid/source", b.integrity("0".repeat(64)));
  const executor: Executor = {
    identity: "scheduler/1",
    async run() {
      await downloading.promise;
      throw new Error("broken dependency");
    },
  };
  await assert.rejects(
    b.build(b.tree({ "/src": src, "/lib": step("lib") }), { store: b.memoryStore(), executor }),
    /broken dependency/,
  );
  assert.ok(cancelled);
});

test("concurrent writers of the same tree all wait for storage and share its failure", async () => {
  const backing = b.memoryStore();
  const failure = new Error("disk full");
  const store: b.Store = {
    ...backing,
    async put(blob, hash) {
      if ((await blob.slice(0, 4).text()) === "LWT1") {
        await setImmediate();
        throw failure;
      }
      return backing.put(blob, hash);
    },
  };
  const ran: string[] = [];
  const executor: Executor = {
    identity: "scheduler/1",
    async run({ key }) {
      ran.push(key);
      return output;
    },
  };
  const action = (name: string) => b.exec({ root: b.tree({}), argv: [name] });
  await assert.rejects(
    b.build(b.tree({ "/a": action("a"), "/b": action("b") }), { store, executor, jobs: 2 }),
    (error) => error === failure,
  );
  assert.deepEqual(ran, []);
});

test("a failed union read aborts outstanding tree reads before draining the merge", async () => {
  const backing = b.memoryStore();
  const left = await b.build(b.tree({ "/a": b.file("a") }), { store: backing });
  const right = await b.build(b.tree({ "/b": b.file("b") }), { store: backing });
  const failure = new Error("tree unavailable");
  let stopped = false;
  const store: b.Store = {
    ...backing,
    async get(hash, signal) {
      if (hash === left.hash) throw failure;
      if (hash !== right.hash) return backing.get(hash);
      assert.ok(signal);
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      assert.equal(signal.reason, failure);
      stopped = true;
      return undefined;
    },
  };
  const combined = b.union(b.prebuilt(left.hash!), b.prebuilt(right.hash!));
  await assert.rejects(b.build(combined, { store }), (error) => error === failure);
  assert.ok(stopped);
});

test("cancelling an HTTP ref lookup interrupts fetch and never starts the action", async (t) => {
  const controller = new AbortController();
  const reason = new Error("stop looking");
  const events: b.BuildEvent[] = [];
  let interrupted = false;
  t.mock.method(globalThis, "fetch", (url: URL, init: RequestInit) => {
    assert.match(url.pathname, /^\/refs\//);
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => {
        interrupted = true;
        reject(init.signal!.reason);
      });
      controller.abort(reason);
    });
  });
  const store = b.overlayStore(b.memoryStore(), b.httpStore("https://example.invalid"));
  await assert.rejects(
    b.build(step("compile"), {
      store,
      signal: controller.signal,
      onProgress: (event) => events.push(event),
    }),
    (error) => error === reason,
  );
  assert.ok(interrupted);
  assert.deepEqual(events, []);
});
