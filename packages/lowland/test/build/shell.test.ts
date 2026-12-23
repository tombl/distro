// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import type { Executor } from "../../src/build/build.ts";
import * as b from "../../src/build/index.ts";
import { type Shell, ShellExit } from "../../src/build/shell.ts";
import type { Exec } from "../../src/build/value.ts";
import type { Guest } from "../../src/guest/index.ts";

const step = (name: string, root: b.Artifact = b.tree({})) =>
  b.exec({ root, argv: [name], label: name });
const output = { kind: "symlink", target: "done", packs: [] } as const;
const guest = {} as Guest;

/** An executor whose steps named "fail…" fail, with the order things ran in. */
function recorder() {
  const ran: string[] = [];
  const executor: Executor = {
    identity: "shell/1",
    async run({ label }, { shell, signal }) {
      if (shell?.when === "instead") await shell.open(guest);
      ran.push(label!);
      if (label!.startsWith("fail")) {
        const error = new Error(`${label} failed`);
        await shell?.open(guest, error);
        throw error;
      }
      if (shell?.when === "after") await shell.open(guest);
      signal.throwIfAborted();
      return output;
    },
  };
  const open: Shell["open"] = async (_guest, { label }) => {
    ran.push(`shell ${label}`);
    return 7;
  };
  return { ran, executor, open, store: b.memoryStore() };
}

test("instead builds only the target's inputs, even if the target is cached", async () => {
  const { ran, executor, open, store } = recorder();
  const target = step("target", b.tree({ "/dep": step("dep") }));
  const graph = b.tree({
    "/other": step("other"),
    "/same": step("target", b.tree({ "/dep": step("dep") })),
    "/target": target,
  });
  const shell: Shell = { when: "instead", target: target.source as Exec, open };
  for (const expected of [["dep", "shell target"], ["shell target"]]) {
    ran.length = 0;
    await assert.rejects(
      b.build(graph, { store, executor, shell }),
      (error) => error instanceof ShellExit && error.code === 7,
    );
    assert.deepEqual(ran, expected);
  }
  ran.length = 0;
  await b.build(graph, { store, executor });
  assert.deepEqual(ran.toSorted(), ["other", "target"]);
  ran.length = 0;
  await assert.rejects(b.build(graph, { store, executor, shell }), ShellExit);
  assert.deepEqual(ran, ["shell target"]);
});

test("after reruns a cached target once and still resolves to the result", async () => {
  const { ran, executor, open, store } = recorder();
  const target = step("target", b.tree({ "/dep": step("dep") }));
  const graph = b.tree({
    "/same": step("target", b.tree({ "/dep": step("dep") })),
    "/target": target,
  });
  const plain = await b.build(graph, { store, executor });
  ran.length = 0;
  const result = await b.build(graph, {
    store,
    executor,
    shell: { when: "after", target: target.source as Exec, open },
  });
  assert.equal(result.hash, plain.hash);
  assert.deepEqual(ran, ["target", "shell target"]);
});

test("on-error keeps the first failing step alive while its siblings are cancelled", async () => {
  const { ran, executor, store } = recorder();
  const cancelled = Promise.withResolvers<void>();
  const steps: Executor = {
    ...executor,
    async run(action, context) {
      if (action.label !== "slow") return executor.run(action, context);
      await new Promise<void>((resolve) =>
        context.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      cancelled.resolve();
      // It fails too, which must neither open a second shell nor be reported.
      return executor.run({ ...action, label: "fail slow" }, context);
    },
  };
  let kept: AbortSignal | undefined;
  const watched: Executor = {
    ...steps,
    run(action, context) {
      if (action.label === "fail") kept = context.signal;
      return steps.run(action, context);
    },
  };
  const open: Shell["open"] = async (_guest, { label }, error) => {
    ran.push(`shell ${label}: ${error?.message}`);
    await cancelled.promise;
    assert.equal(kept!.aborted, false);
    return 0;
  };
  const graph = b.tree({
    "/a": step("slow"),
    "/b": step("app", b.tree({ "/dep": step("fail") })),
    "/c": step("queued"),
  });
  await assert.rejects(
    b.build(graph, { store, executor: watched, jobs: 2, shell: { when: "on-error", open } }),
    /^Error: fail failed$/,
  );
  assert.equal(ran.filter((name) => name.startsWith("shell")).join(), "shell fail: fail failed");
  assert.ok(!ran.includes("app"));
});

test("the caller can cancel a build while its shell is open", async () => {
  const { executor, store } = recorder();
  const controller = new AbortController();
  let kept: AbortSignal | undefined;
  const watched: Executor = {
    ...executor,
    run(action, context) {
      kept = context.signal;
      return executor.run(action, context);
    },
  };
  const reason = new Error("stopped");
  const open: Shell["open"] = async () => {
    controller.abort(reason);
    assert.equal(kept!.reason, reason);
    return 1;
  };
  const target = step("target");
  await assert.rejects(
    b.build(target, {
      store,
      executor: watched,
      signal: controller.signal,
      shell: { when: "after", target: target.source as Exec, open },
    }),
    (error) => error === reason,
  );
});

test("offline builds use stores and local assets but never fetch over HTTP", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response("remote"));
  const store = b.memoryStore();
  const hash = await store.put(new Blob(["stored"]));
  const stored = b.fetch("https://example.invalid/stored", b.integrity(hash));
  assert.equal(
    await (await (await b.build(stored, { store, offline: true })).read()).text(),
    "stored",
  );
  const local = await b.build(b.host(import.meta.url), { store, offline: true });
  assert.match(await (await local.read()).text(), /offline builds use stores/);
  for (const missing of [
    b.fetch("https://example.invalid/source", b.integrity("0".repeat(64))),
    b.host("http://example.invalid/asset"),
  ]) {
    await assert.rejects(
      b.build(missing, { store, offline: true }),
      /cannot fetch https?:\/\/example\.invalid\/\w+ offline/,
    );
  }
  assert.equal(request.mock.callCount(), 0);
});
