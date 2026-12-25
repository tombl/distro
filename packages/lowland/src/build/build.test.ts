// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { type ImageDirectory, type ImageNode, writeImage } from "../erofs.ts";
import { directory, file as file_node, list, symlink as symlink_node } from "../../test/trees.ts";
import {
  type Artifact,
  build,
  type BuildEvent,
  type BuildOptions,
  download,
  exec,
  file,
  image,
  memoryStore,
  merge,
  select,
  type Step,
  type Store,
  symlink,
  tree,
  union,
} from "./index.ts";

type Program = (root: ImageDirectory, step: Step, signal: AbortSignal) => unknown;

/** Runs the program its command names, and records the commands. */
function programs(named: Record<string, Program>, identity = "test") {
  const ran: string[] = [];
  return {
    ran,
    identity,
    async run(step: Step, { signal }: { signal: AbortSignal }) {
      ran.push(step.argv.join(" "));
      const output = await named[step.argv[0]!]!(step.root, step, signal);
      return typeof output === "string" ? file_node(output) : (output as ImageNode);
    },
  };
}

const no_programs = programs({});

const built = async (artifact: Artifact, options: Partial<BuildOptions> = {}) =>
  build(artifact, { store: memoryStore(), executor: no_programs, ...options });

async function text(node: ImageNode | undefined): Promise<string> {
  assert.equal(node?.type, "file");
  return node.data.text();
}

function find(node: ImageNode | undefined, path: string): ImageNode | undefined {
  for (const name of path.split("/").filter(Boolean))
    node = node?.type === "directory" ? node.entries.get(name) : undefined;
  return node;
}

test("a tree holds artifacts at paths", async () => {
  const inner = tree({ "/program": file("#!/bin/sh\n", { mode: 0o755 }), "/link": symlink("a") });
  const root = tree({
    "/empty": tree({}),
    "/usr/bin": inner,
    "/usr/bin/more": file("more"),
    "/copy": select(inner, "/program"),
  });
  const expected = directory({
    empty: directory({}),
    usr: directory({
      bin: directory({
        program: file_node("#!/bin/sh\n", 0o755),
        link: symlink_node("a"),
        more: file_node("more"),
      }),
    }),
    copy: file_node("#!/bin/sh\n", 0o755),
  });
  assert.deepEqual(await list(await built(root)), await list(expected));
  assert.deepEqual(await list(await built(select(root, "/usr/bin"))), {
    "": 0o755,
    "/link": "a",
    "/more": [0o644, btoa("more")],
    "/program": [0o755, btoa("#!/bin/sh\n")],
  });
});

test("a file is read from its URL at each build", async () => {
  const self = await built(file(new URL(import.meta.url)));
  assert.match(await text(self), /a file is read from its URL/);
  await assert.rejects(built(file(new URL("./missing", import.meta.url))), /missing/);
});

test("paths, targets and hashes that can't be right are errors", () => {
  for (const path of ["relative", "/a/../b", "/./a", "/a\0"])
    assert.throws(() => tree({ [path]: file("") }), /absolute path/);
  assert.throws(() => symlink(""), /symlink target/);
  assert.throws(() => download("https://example.com/", "sha1-abc"), /integrity/);
  assert.throws(() => exec({ root: tree({}), argv: [] }), /command/);
});

test("a union doesn't depend on the order, and differences are errors", async () => {
  const a = tree({ "/bin/a": file("a"), "/shared": file("same") });
  const b = tree({ "/bin/b": file("b"), "/shared": file("same") });
  const c = tree({ "/bin/c": symlink("a") });
  const one = await list(await built(union(a, b, c)));
  assert.deepEqual(Object.keys(one).sort(), ["", "/bin", "/bin/a", "/bin/b", "/bin/c", "/shared"]);
  assert.deepEqual(await list(await built(union(c, b, a, b))), one);

  await assert.rejects(
    built(union(a, tree({ "/bin/a": symlink("b") }))),
    /^Error: \/bin\/a is a file with mode 644 and hash ca978112ca1b in a tree, but a link to b in a tree$/,
  );
  await assert.rejects(built(union(a, tree({ "/bin": file("") }))), /\/bin is a directory/);
  await assert.rejects(built(tree({ "/a": file("a"), "/a/b": file("b") })), /\/a is a file/);
  await assert.rejects(built(tree({ "/": file("a") })), /not a directory/);
  await assert.rejects(built(union(file("a"))), /not a directory/);
  await assert.rejects(built(select(a, "/bin/x/y")), /there is no \/bin\/x\/y of a tree/);
});

test("in a merge the later directory wins", async () => {
  const a = tree({ "/d/a": file("a"), "/x": tree({ "/inside": file("") }), "/y": file("y") });
  const b = tree({ "/d/a": file("b"), "/x": file("x"), "/y/inside": file("") });
  const merged = await built(merge(a, b));
  assert.equal(await text(find(merged, "/d/a")), "b");
  assert.equal(await text(find(merged, "/x")), "x");
  assert.deepEqual(Object.keys(await list(find(merged, "/y")!)), ["", "/inside"]);
  // A file in between hides the first directory's entries.
  assert.deepEqual(
    Object.keys(await list(await built(merge(a, b, tree({ "/x/new": file("") }))))).filter((path) =>
      path.startsWith("/x"),
    ),
    ["/x", "/x/new"],
  );
});

test("adding a file to a directory keeps the directory's mode", async () => {
  const make = programs({
    make: () => directory({ tmp: directory({ a: file_node("a") }, 0o1777) }, 0o700),
  });
  const root = exec({ root: tree({}), argv: ["make"] });
  for (const paths of [
    { "/": root, "/tmp/b": file("b") },
    { "/tmp/b": file("b"), "/": root },
  ]) {
    const { "": mode, "/tmp": tmp } = await list(await built(tree(paths), { executor: make }));
    // The root itself is always 755.
    assert.deepEqual([mode, tmp], [0o755, 0o1777]);
  }
});

test("a command runs again only if it or its root changes", async () => {
  const store = memoryStore();
  const cat: Program = async (root) => `${await text(root.entries.get("in"))}!`;
  const executor = programs({ cat });
  const step = (input: string, options = {}) =>
    exec({ root: tree({ "/in": file(input) }), argv: ["cat"], ...options });
  const events: BuildEvent[] = [];
  const run = async (artifact: Artifact, using = executor) => {
    const before = using.ran.length;
    const node = await build(artifact, {
      store,
      executor: using,
      onProgress: (event) => events.push(event),
    });
    return [await text(node), using.ran.length - before];
  };

  assert.deepEqual(await run(step("a", { env: { A: "1", B: "2" } })), ["a!", 1]);
  assert.deepEqual(await run(step("a", { env: { B: "2", A: "1" }, label: "named" })), ["a!", 0]);
  assert.deepEqual(events, [
    { type: "start", label: "cat" },
    { type: "done", label: "cat", cached: false },
    { type: "done", label: "named", cached: true },
  ]);
  for (const changed of [
    step("b"),
    step("a", { env: { A: "1" } }),
    step("a", { cwd: "/in" }),
    step("a", { argv: ["cat", "-n"] }),
  ])
    assert.equal((await run(changed))[1], 1);
  assert.equal((await run(step("b"), programs({ cat }, "another")))[1], 1);
});

test("a step isn't run again when a rebuilt input is the same", async () => {
  const executor = programs({
    compile: async (root) => ((await text(root.entries.get("in"))).startsWith("x") ? "x" : "y"),
    link: async (root) => `linked ${await text(root.entries.get("object"))}`,
  });
  const store = memoryStore();
  const link = (source: string) => {
    const object = exec({ root: tree({ "/in": file(source) }), argv: ["compile"] });
    return exec({ root: tree({ "/object": object }), argv: ["link"] });
  };
  await build(link("x"), { store, executor });
  await build(link("x with a comment"), { store, executor });
  assert.deepEqual(executor.ran, ["compile", "link", "compile"]);
});

test("an artifact is built once, wherever it is used", async () => {
  const executor = programs({ make: () => directory({ a: file_node("a"), b: file_node("b") }) });
  const make = () => exec({ root: tree({}), argv: ["make"] });
  const one = make();
  const root = tree({ "/a": select(one, "/a"), "/b": select(one, "/b"), "/c": make() });
  assert.equal(await text(find(await built(root, { executor, jobs: 8 }), "/c/b")), "b");
  assert.deepEqual(executor.ran, ["make"]);
});

/** A store whose contents can be taken away. */
function losing_store(): Store & { lose(contents: string): void; cut(contents: string): void } {
  const store = memoryStore();
  const changed = new Map<string, Blob | undefined>();
  const hash = (contents: string) => createHash("sha256").update(contents).digest("hex");
  return {
    ...store,
    get: async (key) => (changed.has(key) ? changed.get(key) : store.get(key)),
    async put(blob) {
      const key = await store.put(blob);
      changed.delete(key);
      return key;
    },
    lose: (contents) => changed.set(hash(contents), undefined),
    cut: (contents) => changed.set(hash(contents), new Blob([contents.slice(1)])),
  };
}

test("a step whose result is no longer whole runs again, and no other does", async () => {
  const executor = programs({
    one: () => directory({ deep: directory({ one: file_node("one") }) }),
    two: () => directory({ two: file_node("two") }),
  });
  const step = (name: string) => exec({ root: tree({}), argv: [name] });
  const both = union(step("one"), step("two"));
  const store = losing_store();
  const expected = await list(await build(both, { store, executor }));
  for (const damage of [() => store.lose("one"), () => store.cut("one")]) {
    executor.ran.length = 0;
    damage();
    assert.deepEqual(await list(await build(both, { store, executor })), expected);
    assert.deepEqual(executor.ran, ["one"]);
  }
});

test("jobs limits how many commands run at a time", async () => {
  let running = 0;
  let most = 0;
  const executor = programs({
    async step() {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return "";
    },
  });
  const steps = Array.from({ length: 10 }, (_, i) =>
    exec({ root: tree({}), argv: ["step", `${i}`] }),
  );
  const root = tree(Object.fromEntries(steps.map((step, i) => [`/${i}`, step])));
  await built(root, { executor, jobs: 3 });
  assert.equal(most, 3);
  await assert.rejects(built(root, { executor, jobs: 0 }), RangeError);
});

test("a failure stops the other commands before the build ends", async () => {
  const problem = new Error("it broke");
  let stopped = false;
  const executor = programs({
    async slow(_root, _step, signal) {
      await once(signal, "abort");
      await new Promise((resolve) => setTimeout(resolve, 20));
      stopped = true;
      throw signal.reason;
    },
    async fail() {
      throw problem;
    },
    never: () => assert.fail("a command started after the failure"),
  });
  const step = (name: string) => exec({ root: tree({}), argv: [name] });
  const root = union(step("slow"), step("fail"), step("never"));
  await assert.rejects(built(root, { executor, jobs: 2 }), (error) => error === problem);
  assert.ok(stopped);
});

test("a build can be cancelled", async () => {
  const controller = new AbortController();
  const executor = programs({
    async wait(_root, _step, signal) {
      controller.abort(new Error("enough"));
      signal.throwIfAborted();
    },
  });
  const step = exec({ root: tree({}), argv: ["wait"] });
  const store = memoryStore();
  const { signal } = controller;
  await assert.rejects(build(step, { store, executor, signal }), /enough/);
  await assert.rejects(build(file(""), { store, executor, signal }), /enough/);
});

async function serve(t: TestContext, listener: RequestListener) {
  const server = createServer(listener).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

const integrity = (contents: string) =>
  `sha256-${createHash("sha256").update(contents).digest("base64")}`;

test("a download is checked, kept, and tried again", async (t) => {
  let requests = 0;
  const url = await serve(t, ({ url }, response) => {
    requests++;
    if (url === "/missing") response.writeHead(404);
    // The first answer is cut off.
    else if (requests === 1) response.writeHead(200, { "content-length": 100 }).write("con");
    if (requests === 1) setTimeout(() => response.destroy(), 10);
    else response.end("contents");
  });
  const store = losing_store();
  const get = (path: string, contents = "contents") =>
    built(download(new URL(path, url), integrity(contents)), { store });

  assert.equal(await text(await get("/file")), "contents");
  assert.equal(requests, 2);
  assert.equal(await text(await get("/elsewhere")), "contents");
  assert.equal(requests, 2);
  store.cut("contents");
  assert.equal(await text(await get("/file")), "contents");
  assert.equal(requests, 3);

  await assert.rejects(get("/file", "expected"), /\/file has SHA-256 d1b2a59fbea7/);
  await assert.rejects(get("/missing", "other"), /could not download .*\/missing: 404/);
  assert.equal(requests, 5);
});

test("an image is the directory in it", async () => {
  const contents = directory({ a: file_node("a", 0o755), d: directory({ l: symlink_node("a") }) });
  const store = memoryStore();
  const artifact = image(file(writeImage(contents)));
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await list(await built(artifact, { store })), await list(contents));
  await assert.rejects(built(image(tree({}))), /not an image/);
});
