// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { BUILD_CPUS } from "../../src/build/config.ts";
import { capture } from "../../src/build/executor.ts";
import { packTree } from "../../src/erofs/write.ts";
import type { FileSystem } from "../../src/guest/index.ts";

type Tree = { [name: string]: Tree | string | Error };

/** A guest filesystem over `tree`, which records what is in progress. Each
 *  entry of `tree` is a directory, a file's bytes, or an error from lstat.
 *  Files read a byte at a time, and those named "slow…" take longest. */
function fake_fs(tree: Tree) {
  const state = { active: 0, peak: 0, open: 0, started: [] as string[] };
  const lookup = (path: string) =>
    path
      .split("/")
      .slice(2)
      .reduce<Tree | string | Error>((node, name) => (node as Tree)[name]!, tree);
  const fs = {
    async lstat(path: string) {
      state.started.push(path);
      state.peak = Math.max(state.peak, ++state.active);
      await setImmediate();
      state.active--;
      const node = lookup(path);
      if (node instanceof Error) throw node;
      const isFile = typeof node === "string";
      const size = isFile ? node.length : 0;
      return { isFile, isDirectory: !isFile, isSymlink: false, mode: 0o644, size };
    },
    async *readDir(path: string) {
      for (const name of Object.keys(lookup(path))) yield { name };
    },
    async open(path: string) {
      state.open++;
      const data = new TextEncoder().encode(lookup(path) as string);
      return {
        readable: (async function* () {
          for (const byte of data) {
            for (let i = path.includes("slow") ? 20 : 1; i > 0; i--) await setImmediate();
            yield Uint8Array.of(byte);
          }
        })(),
        async [Symbol.asyncDispose]() {
          await setImmediate();
          state.open--;
        },
      };
    },
  };
  return { fs: fs as unknown as FileSystem, state };
}

const signal = new AbortController().signal;
const budget = () => ({ bytes: 1000, entries: 1000 });
const numbered = (count: number, value: string) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}`, value]));

test("capture overlaps a few entries and keeps the directory's order", async () => {
  const tree = { slow: "first", dir: { slow: "a", quick: "b", empty: {} }, ...numbered(30, "x") };
  const { fs, state } = fake_fs(tree);
  const output = await capture(fs, "/out", signal, budget());
  assert.equal(state.peak, BUILD_CPUS);
  assert.equal(state.open, 0);
  assert.ok(output.type === "directory");
  assert.deepEqual([...output.entries.keys()], Object.keys(tree));
  const dir = output.entries.get("dir")!;
  assert.ok(dir.type === "directory" && dir.entries instanceof Map);
  assert.deepEqual([...dir.entries.keys()], ["slow", "quick", "empty"]);
  const slow = output.entries.get("slow")!;
  assert.ok(slow.type === "file" && slow.data instanceof Blob);
  assert.equal(await slow.data.text(), "first");
  packTree(output);
});

test("a failed capture starts nothing more and settles what is running", async () => {
  const { fs, state } = fake_fs({ slow: "contents", bad: new Error("EIO"), ...numbered(30, "x") });
  await assert.rejects(capture(fs, "/out", signal, budget()), /cannot capture \/out\/bad: .*EIO/);
  assert.deepEqual([state.active, state.open], [0, 0]);
  assert.ok(state.started.length < 10);
  const { length } = state.started;
  await setImmediate();
  assert.equal(state.started.length, length);
});

test("capture reports errors in input order even when a later entry fails first", async () => {
  const { fs } = fake_fs({ "slow-large": "xxxxx", bad: new Error("EIO") });
  // The size limit is only reached while reading, after the second has failed.
  const lying = Object.assign(Object.create(fs), {
    lstat: async (path: string) => ({ ...(await fs.lstat(path)), size: 0 }),
  });
  await assert.rejects(
    capture(lying, "/out", signal, { bytes: 3, entries: 10 }),
    /output size limit exceeded at \/out\/slow-large/,
  );
});

test("files read at once share the size limit", async () => {
  // Each fits alone, and both are open before either is read.
  const run = (bytes: number) => {
    const { fs, state } = fake_fs({ a: "12345", b: "12345" });
    return { state, output: capture(fs, "/out", signal, { bytes, entries: 10 }) };
  };
  await run(10).output;
  const { state, output } = run(9);
  await assert.rejects(output, /output size limit exceeded/);
  assert.equal(state.open, 0);
});

test("the entry limit counts the root and stops a directory listing", async () => {
  const run = (entries: number) => {
    const { fs, state } = fake_fs(numbered(5, "x"));
    return { state, output: capture(fs, "/out", signal, { bytes: 100, entries }) };
  };
  await run(6).output;
  const { state, output } = run(5);
  await assert.rejects(output, /too many entries at \/out\/f4/);
  assert.deepEqual(state.started, ["/out"]);
});

test(
  "cancelling a capture rejects with the reason once its reads settle",
  { timeout: 5000 },
  async (t) => {
    const { fs, state } = fake_fs(
      Object.fromEntries(["slow1", "slow2", "slow3"].map((n) => [n, "x".repeat(50)])),
    );
    const controller = new AbortController();
    const reason = new Error("cancelled by test");
    const output = capture(fs, "/out", controller.signal, budget());
    while (state.open < 3) await setImmediate(undefined, { signal: t.signal });
    controller.abort(reason);
    await assert.rejects(output, (error) => error === reason);
    assert.equal(state.open, 0);
  },
);
