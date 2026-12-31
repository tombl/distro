// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Executor } from "./build.ts";
import { disk } from "./materialize.ts";
import { decode_index } from "./records.ts";
import { decode_tree } from "./tree.ts";
import { diskStore } from "../node/disk-store.ts";
import * as b from "./index.ts";
import { packTree } from "../erofs/index.ts";

async function temporary(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lowland-store-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const data = (text: string) => new TextEncoder().encode(text);

// Exercise the same packed output path as a guest, using only declared inputs.
function compiler(keys: string[]): Executor {
  return {
    identity: "compiler/1;cpus=4",
    async run(step, { ingest }) {
      keys.push(step.key);
      const binary = data(step.root.hash);
      return ingest(
        packTree({
          type: "directory",
          entries: { binary: { type: "file", mode: 0o755, data: binary } },
        }),
      );
    },
  };
}

test("independent stores reproduce action keys and packed outputs from equivalent host and image inputs", async (t) => {
  const dir = await temporary(t);
  const compile = async (name: string, reverse: boolean) => {
    const src = join(dir, name, "source");
    await mkdir(src, { recursive: true });
    const files = ["main.c", "lib.c"];
    for (const file of reverse ? files.reverse() : files) await writeFile(join(src, file), file);
    const store = diskStore(join(dir, name, "store #1"));
    const keys: string[] = [];
    const tool = { type: "file", data: data("compiler"), mode: 0o755 } as const;
    const seed = b.image(b.file(packTree({ type: "directory", entries: { cc: tool } })));
    const source = b.tree({ "/src": b.host(pathToFileURL(src)) });
    const root = reverse ? b.union(source, seed) : b.union(seed, source);
    const lib = b.exec({ root, argv: ["cc", "lib.c"], cwd: "/src" });
    const app = b.exec({
      root: b.tree({ "/": root, "/lib": lib }),
      argv: ["cc", "main.c"],
      cwd: "/src",
    });
    const result = await b.build(app, { store, executor: compiler(keys), jobs: reverse ? 1 : 3 });
    assert.equal(keys.length, 2);
    const reopened = await b.build(b.prebuilt(result.hash!), { store: diskStore(store.directory) });
    const bytes = await (await reopened.read("/binary")).text();
    assert.match(bytes, /^[0-9a-f]{64}$/);
    assert.equal(await (await result.read("/binary")).text(), bytes);
    return { keys, bytes, root: result.hash, packs: result.built.packs };
  };
  assert.deepEqual(await compile("one", false), await compile("two", true));
});

test("a changed guest ABI, CPU count or mount layout invalidates the action, a renamed cache does not", async () => {
  const store = b.memoryStore();
  const keys: string[] = [];
  const root = b.tree({ "/cache/input": b.file("visible") });
  const build = async (identity: string, caches?: Record<string, string>) => {
    const action = b.exec({ root, argv: ["compile"], caches });
    return b.build(action, { store, executor: { ...compiler(keys), identity } });
  };
  await build("guest/1;cpus=1");
  await build("guest/1;cpus=1");
  await build("guest/2;cpus=1");
  await build("guest/2;cpus=2");
  await build("guest/2;cpus=2", { "/cache": "a", "/tmp/cache": "b" });
  await build("guest/2;cpus=2", { "/tmp/cache": "new", "/cache": "other" });
  await build("guest/2;cpus=2", { "/cache2": "a", "/tmp/cache": "b" });
  assert.equal(keys.length, 5);
  assert.equal(new Set(keys).size, 5);
});

test("concurrent builds share a disk store without replacing open objects or leaving temporary files", async (t) => {
  const dir = await temporary(t);
  const store = diskStore(dir);
  const bytes = "same input".repeat(10000);
  const hash = await store.put(new Blob([bytes]));
  const before = await stat((await store.file(hash))!);
  const open = (await store.get(hash))!;
  const action = b.exec({ root: b.tree({ "/input": b.file(bytes) }), argv: ["cc"] });
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      b.build(action, { store: diskStore(dir), executor: compiler([]) }),
    ),
  );
  assert.equal(new Set(results.map((result) => result.hash)).size, 1);
  assert.equal((await stat((await store.file(hash))!)).ino, before.ino);
  assert.equal(await open.text(), bytes);
  const keys: string[] = [];
  const cached = await b.build(action, { store, executor: compiler(keys) });
  assert.deepEqual(keys, []);
  for (const result of results) {
    assert.equal(
      await (await result.read("binary")).text(),
      await (await cached.read("binary")).text(),
    );
  }
  assert.deepEqual(await readdir(join(dir, "tmp")), []);
});

test("disk store cleans up failed writes and reports filesystem errors as errors", async (t) => {
  const dir = await temporary(t);
  const store = diskStore(dir);
  const key = sha256("action");
  const hash = await store.put(new Blob(["ok"]));
  await mkdir(join(dir, "refs", key));
  await assert.rejects(store.putRef(key, hash), { code: "EISDIR" });
  await assert.rejects(store.getRef(key), { code: "EISDIR" });
  const path = store.temporary();
  await writeFile(path, "wrong");
  await assert.rejects(store.adopt(path, hash), /expected an object/);
  const broken = new Blob(["incomplete"]);
  Object.defineProperty(broken, "stream", {
    value: async function* () {
      yield data("first chunk");
      throw new Error("source failed");
    },
  });
  await assert.rejects(store.put(broken), /source failed/);
  assert.equal(await store.get(sha256("first chunk")), undefined);
  assert.deepEqual(await readdir(join(dir, "tmp")), []);
  assert.equal(await (await store.get(hash))!.text(), "ok");
});

test("a store that can't use its directory fails the build, not the process", async (t) => {
  const dir = await temporary(t);
  await writeFile(join(dir, "file"), "");
  const store = diskStore(join(dir, "file"));
  // Long enough for Node to report a rejection nobody handles.
  await new Promise((resolve) => setTimeout(resolve, 10));
  await assert.rejects(b.build(b.file("x"), { store }), { code: "ENOTDIR" });
});

test("dangling action refs fall through to later stores or rebuild, without publishing remote hits locally", async () => {
  const remote = b.memoryStore();
  const keys: string[] = [];
  const executor = compiler(keys);
  const action = b.exec({ root: b.tree({}), argv: ["compile"] });
  const result = await b.build(action, { store: remote, executor });
  const stale = b.memoryStore();
  const key = keys[0]!;
  await stale.putRef(key, sha256("missing record"));
  const local = b.memoryStore();
  const store = b.overlayStore(local, b.overlayStore(stale, remote));
  const hit = await b.build(action, { store, executor });
  assert.equal(hit.hash, result.hash);
  assert.equal(keys.length, 1);
  assert.equal(await local.getRef(key), undefined);
  assert.equal(await local.get(hit.hash!), undefined);
  const rebuilt = await b.build(action, { store: stale, executor });
  assert.equal(rebuilt.hash, result.hash);
  assert.equal(keys.length, 2);
  assert.equal(
    await (await rebuilt.read("binary")).text(),
    await (await result.read("binary")).text(),
  );
});

test("a cached result with a missing directory, index or pack is rebuilt, and nothing else is", async () => {
  const step = (label: string) =>
    b.exec({ label, root: b.tree({ [`/${label}.c`]: b.file(label) }), argv: ["cc"] });
  const [lib, other] = [step("lib"), step("other")];
  const app = (argv: string) =>
    b.exec({ label: "app", root: b.tree({ "/lib": lib, "/other": other }), argv: [argv] });
  const objects = async (store: b.Store) => {
    const { built } = await b.build(lib, { store, executor: compiler([]) });
    assert.equal(built.kind, "tree");
    return [built.hash, built.packs[0]!.index, built.packs[0]!.pack];
  };
  for (const [i, what] of ["directory", "index", "pack"].entries()) {
    const kept = b.memoryStore();
    const lost = new Set<string>();
    const store: b.Store = {
      ...kept,
      get: async (hash) => (lost.has(hash) ? undefined : kept.get(hash)),
      async put(blob, hash) {
        const stored = await kept.put(blob, hash);
        lost.delete(stored);
        return stored;
      },
    };
    const ran: string[] = [];
    // Like a machine, this reads every file in a step's root.
    const executor: Executor = {
      identity: "compiler/1;cpus=4",
      async run(step, context) {
        await disk(step.root, context.store, context.trees);
        ran.push(step.label!);
        return compiler([]).run(step, context);
      },
    };
    await b.build(app("one"), { store, executor });
    assert.deepEqual(ran.splice(0).sort(), ["app", "lib", "other"]);
    lost.add((await objects(kept))[i]!);
    await b.build(app("two"), { store, executor });
    assert.deepEqual(ran.splice(0), ["lib", "app"], what);
    assert.equal(lost.size, 0);
    await b.build(app("three"), { store, executor });
    assert.deepEqual(ran, ["app"]);
  }
});

test("an ordinary build repairs whatever a store lost or cut short", async (t) => {
  const action = b.exec({ root: b.tree({ "/src": b.file("input") }), argv: ["cc"] });
  const lose = {
    "a missing file": (path: string) => rm(path),
    "a file cut short": (path: string) => truncate(path, 5),
    "an empty file": (path: string) => truncate(path, 0),
  };
  for (const [how, damage] of Object.entries(lose)) {
    for (const what of ["directory", "index", "pack", "record", "ref"] as const) {
      const dir = await temporary(t);
      const store = diskStore(dir);
      const keys: string[] = [];
      const build = () => b.build(action, { store, executor: compiler(keys) });
      const { built, read } = await build();
      assert.equal(built.kind, "tree");
      const text = await (await read("binary")).text();
      const { pack, index } = built.packs[0]!;
      const record = (await store.getRef(keys[0]!))!;
      const object = { directory: built.hash, index, pack, record }[what as "pack"];
      await damage(join(dir, object ? `objects/${object}` : `refs/${keys[0]}`));

      // Both of a result's readers find it, at once or in turn.
      const again = await build();
      const [disk, file] = await Promise.all([again.disk(), again.read("binary")]);
      assert.ok(disk.capacity > 0);
      assert.equal(await file.text(), text, `${how}: ${what}`);
      assert.equal(keys.length, 2, `${how}: ${what} was built again once`);
      await (await build()).disk();
      assert.equal(keys.length, 2, `${how}: ${what} stays repaired`);
    }
  }
});

test("a memory store keeps bytes whose file has gone", async (t) => {
  const path = join(await temporary(t), "source");
  await writeFile(path, "contents");
  const store = b.memoryStore();
  await b.build(b.host(pathToFileURL(path)), { store });
  await rm(path);
  const result = await b.build(b.file("contents"), { store });
  assert.equal(await (await result.read()).text(), "contents");
});

// What a crash or a full disk leaves: an object whose name is right and
// whose bytes stop early.
test("a store repairs any object that was cut short, and keeps the others", async (t) => {
  const dir = await temporary(t);
  let requests = 0;
  const server = createServer((_, res) => {
    requests++;
    res.end("a download");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const integrity = createHash("sha256").update("a download").digest("base64");
  const image = b.file(packTree({ type: "directory", entries: {} }));
  const step = b.exec({
    root: b.tree({
      "/": b.image(image),
      "/input": b.file("input"),
      "/download": b.fetch(`http://127.0.0.1:${port}/`, `sha256-${integrity}`),
    }),
    argv: ["cc"],
  });
  const build = async (name: string) => {
    const keys: string[] = [];
    const store = diskStore(join(dir, name));
    const result = await b.build(step, { store, executor: compiler(keys), whole: true });
    return { runs: keys.length, bytes: await (await result.read("binary")).text() };
  };
  const { bytes } = await build("intact");
  const objects = await readdir(join(dir, "intact/objects"));
  assert.ok(objects.length > 6);
  for (const size of [0, 3]) {
    for (const hash of objects) {
      const name = `${hash}-${size}`;
      await cp(join(dir, "intact"), join(dir, name), { recursive: true });
      const path = join(dir, name, "objects", hash);
      const magic = (await readFile(path)).subarray(0, 4).toString("latin1");
      await truncate(path, size);
      requests = 0;
      const repaired = await build(name);
      const what = `${JSON.stringify(magic)} cut to ${size} bytes`;
      assert.equal(repaired.bytes, bytes, what);
      assert.ok(repaired.runs <= 1, what);
      assert.equal(requests, hash === sha256("a download") ? 1 : 0, what);
      assert.deepEqual(await build(name), { runs: 0, bytes }, what);
    }
  }
});

// Cut between two entries, a tree or an index still decodes. A step that reads
// one with a file missing would cache a wrong result.
test("a tree or index that lost an entry is rebuilt, not built from", async (t) => {
  const dir = await temporary(t);
  const data = (text: string) => ({ type: "file", data: new TextEncoder().encode(text) }) as const;
  const executor: Executor = {
    identity: "list/1",
    async run({ label, root }, { store, trees, ingest }) {
      if (label === "make")
        return ingest(packTree({ type: "directory", entries: { a: data("a"), b: data("b") } }));
      await disk(root, store, trees);
      const names = (await trees.read(root.hash)).map(({ name }) => name).join(" ");
      return ingest(packTree({ type: "directory", entries: { names: data(names) } }));
    },
  };
  const made = b.exec({ label: "make", root: b.tree({}), argv: ["make"] });
  const list = b.exec({ label: "list", root: made, argv: ["ls"] });
  const names = async (store: b.Store) =>
    (await (await b.build(list, { store, executor })).read("names")).text();
  for (const [what, decode] of [
    ["tree", decode_tree],
    ["index", decode_index],
  ] as const) {
    const store = diskStore(join(dir, what));
    const { built } = await b.build(made, { store, executor });
    assert.ok(built.kind === "tree");
    const path = join(dir, what, "objects", what === "tree" ? built.hash : built.packs[0]!.index);
    const bytes = await readFile(path);
    const decodes = (size: number) => {
      try {
        return [...decode(bytes.subarray(0, size))].length === 1;
      } catch {
        return false;
      }
    };
    const size = [...bytes.keys()].find(decodes);
    assert.ok(size, what);
    await truncate(path, size);
    assert.equal(await names(store), "a b", what);
    assert.deepEqual(await readFile(path), bytes, what);
  }
});

test("a file with other bytes of the same length is replaced, not built from", async (t) => {
  const dir = await temporary(t);
  const executor: Executor = {
    identity: "copy/1",
    async run({ root }, { store, trees }) {
      const image = await disk(root, store, trees);
      const bytes = new Uint8Array(image.capacity);
      await image.read(0, bytes);
      const [text] = /abc|def/.exec(new TextDecoder().decode(bytes))!;
      return (await b.build(b.file(text), { store })).built;
    },
  };
  const store = diskStore(dir);
  const input = b.tree({ "/input": b.file("abc") });
  await b.build(input, { store });
  await writeFile(join(dir, "objects", sha256("abc")), "def");
  const copy = b.exec({ root: input, argv: ["cp"] });
  assert.equal(await (await (await b.build(copy, { store, executor })).read()).text(), "abc");
  assert.equal(await readFile(join(dir, "objects", sha256("abc")), "utf8"), "abc");
});

test("an image with other bytes of the same length is replaced, not read", async (t) => {
  const dir = await temporary(t);
  const store = diskStore(dir);
  const a = { type: "file", data: data("right".repeat(2000)) } as const;
  const image = packTree({ type: "directory", entries: { a } });
  const bytes = new Uint8Array(await image.arrayBuffer());
  await b.build(b.file(bytes), { store });
  const at = Buffer.from(bytes).indexOf("right");
  assert.ok(at > 0);
  const other = Uint8Array.from(bytes);
  other.set(data("wrong"), at);
  await writeFile(join(dir, "objects", sha256(bytes)), other);
  const built = await b.build(b.image(b.file(bytes)), { store });
  assert.equal(await (await built.read("/a")).text(), "right".repeat(2000));
});

test("a pinned download is never the wrong bytes, even in a store that keeps them", async () => {
  const url = "https://example.invalid/source";
  const hash = sha256("whole");
  const store: b.Store = {
    ...b.memoryStore(),
    writable: false,
    get: async () => new Blob(["cut"]),
  };
  await assert.rejects(
    b.build(b.fetch(url, b.integrity(hash)), { store, offline: true }),
    /the store's copy of https:\/\/example.invalid\/source is damaged/,
  );
});

test("a damaged copy of a remote object is copied again, not rebuilt", async (t) => {
  const dir = await temporary(t);
  const remote = b.memoryStore();
  const keys: string[] = [];
  const executor = compiler(keys);
  const step = b.exec({ root: b.tree({}), argv: ["cc"] });
  const { built } = await b.build(step, { store: remote, executor });
  const store = b.overlayStore(diskStore(dir), remote);
  const build = () => b.build(step, { store, executor, whole: true });
  await build();
  const { pack, index } = built.packs[0]!;
  for (const hash of [(await remote.getRef(keys[0]!))!, pack, index]) {
    await truncate(join(dir, "objects", hash), 3);
    assert.match(await (await (await build()).read("binary")).text(), /^[0-9a-f]{64}$/);
    const { size } = (await remote.get(hash))!;
    assert.equal((await stat(join(dir, "objects", hash))).size, size);
  }
  assert.equal(keys.length, 1);
});

test("HTTP substitution defers output bytes, distinguishes holes from corruption and supports read-only hits", async (t) => {
  const dir = await temporary(t);
  const remote = diskStore(dir);
  const keys: string[] = [];
  const executor = compiler(keys);
  const root = b.tree({ "/src": b.file("input") });
  const action = b.exec({ root, argv: ["compile"] });
  const built = await b.build(action, { store: remote, executor });
  const { pack, index } = built.built.packs[0]!;
  const requested: string[] = [];
  let missing: string | undefined;
  let corrupt: string | undefined;
  let busy = true;
  const server = createServer(async (req, res) => {
    const [, , kind, id] = req.url!.split("/");
    requested.push(id!);
    if (id === corrupt) return res.end("wrong bytes");
    if (busy) {
      busy = false;
      return res.writeHead(503).end();
    }
    if (id !== missing) {
      if (kind === "refs") {
        const hash = await remote.getRef(id!);
        if (hash) return res.end(hash + "\n");
      } else {
        const blob = await remote.get(id!);
        if (blob) return res.end(new Uint8Array(await blob.arrayBuffer()));
      }
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const http = b.httpStore(`http://127.0.0.1:${address.port}/cache`);
  const local = b.memoryStore();
  const hit = await b.build(action, { store: b.overlayStore(local, http), executor });
  assert.deepEqual(requested, [keys[0], keys[0], await remote.getRef(keys[0]!)]);
  assert.equal(hit.hash, built.hash);
  assert.equal(await local.getRef(keys[0]!), undefined);
  const text = await (await built.read("binary")).text();
  assert.equal(await (await hit.read("binary")).text(), text);
  assert.ok(await local.get(pack));
  assert.equal(keys.length, 1);
  // Whatever the host lost or serves damaged is built here instead.
  for (const lose of [(hash?: string) => (missing = hash), (hash?: string) => (corrupt = hash)]) {
    for (const hash of [built.hash, index, pack]) {
      const store = b.overlayStore(b.memoryStore(), http);
      const result = await b.build(action, { store, executor });
      assert.equal(keys.splice(1).length, 0);
      lose(hash);
      assert.equal(await (await result.read("binary")).text(), text);
      assert.equal(keys.splice(1).length, 1);
      lose(undefined);
    }
  }
  const direct = await b.build(action, { store: http, executor });
  assert.equal(direct.hash, built.hash);
  missing = await remote.getRef(keys[0]!);
  await assert.rejects(
    b.build(action, { store: http, executor }),
    /read-only store has no result for compile/,
  );
  assert.equal(keys.length, 1);
});
