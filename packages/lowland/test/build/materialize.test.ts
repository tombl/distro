// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { lstat, mkdtemp, readFile, readlink, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { extract } from "../../src/cli/extract.ts";
import * as b from "../../src/build/index.ts";
import { packTree } from "../../src/erofs/index.ts";

const payload = "same bytes in both files".repeat(300);
const packed = b.image(
  b.file(
    packTree({
      type: "directory",
      entries: {
        hidden: { type: "file", data: new TextEncoder().encode("invisible content") },
        bin: {
          type: "directory",
          mode: 0o750,
          entries: {
            app: { type: "file", data: new TextEncoder().encode(payload), mode: 0o755 },
          },
        },
      },
    }),
  ),
);
const composed = b.merge(
  packed,
  b.tree({
    "/hidden": b.file("replacement"),
    "/alias": b.symlink("bin/app"),
    "/copy": b.file(payload),
    "/empty": b.file(""),
  }),
);

test("the same visible files give the same read-only disk regardless of storage layout", async () => {
  const disk = async (artifact: b.Artifact) => {
    const storage = await (await b.build(artifact, { store: b.memoryStore() })).disk();
    assert.equal(storage.write, undefined);
    const data = new Uint8Array(storage.capacity);
    assert.equal(await storage.read(0, data), data.length);
    return data;
  };
  const other = b.image(
    b.file(
      packTree({
        type: "directory",
        entries: {
          hidden: { type: "file", data: new TextEncoder().encode("replacement") },
          alias: { type: "symlink", target: "bin/app" },
          copy: { type: "file", data: new TextEncoder().encode(payload) },
          empty: { type: "file", data: new Uint8Array() },
          bin: {
            type: "directory",
            mode: 0o750,
            entries: {
              app: { type: "file", data: new TextEncoder().encode(payload), mode: 0o755 },
            },
          },
        },
      }),
    ),
  );
  const data = await disk(composed);
  assert.equal(new TextDecoder().decode(data).includes("invisible content"), false);
  assert.deepEqual(data, await disk(other));
  await assert.rejects(disk(b.file("x")), /needs a tree/);
});

test("extract writes files, modes and links exclusively, including single-file and link outputs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lowland-extract-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = b.memoryStore();
  const result = await b.build(composed, { store });
  const out = join(dir, "tree #1");
  await extract(result, pathToFileURL(out));
  assert.equal(await readFile(join(out, "bin/app"), "utf8"), payload);
  assert.equal((await lstat(join(out, "bin/app"))).mode & 0o777, 0o755);
  assert.equal((await lstat(join(out, "bin"))).mode & 0o777, 0o750);
  assert.equal(await readlink(join(out, "alias")), "bin/app");
  assert.equal(await readFile(join(out, "empty"), "utf8"), "");
  await assert.rejects(extract(result, out), { code: "EEXIST" });
  const link = join(dir, "link");
  await symlink(out, link);
  await assert.rejects(extract(result, link), { code: "EEXIST" });
  const file = await b.build(b.file("contents", { mode: 0o4755 }), { store });
  const target = join(dir, "target");
  await extract(file, target);
  assert.equal((await lstat(target)).mode & 0o7777, 0o755);
  const single = await b.build(b.symlink("target"), { store });
  await extract(single, join(dir, "single"));
  await assert.rejects(extract(file, join(dir, "single")), { code: "EEXIST" });
  assert.equal(await readFile(target, "utf8"), "contents");
});

test("a missing pack fails disk and cleans up partial extraction", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lowland-extract-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = b.memoryStore();
  const result = await b.build(packed, { store });
  const { pack } = result.built.packs[0]!;
  const incomplete = await b.build(b.prebuilt(result.hash!), {
    store: { ...store, get: async (hash) => (hash === pack ? undefined : store.get(hash)) },
  });
  await assert.rejects(incomplete.disk(), /no file/);
  await assert.rejects(extract(incomplete, join(dir, "out")), /no file/);
  await assert.rejects(lstat(join(dir, "out")), { code: "ENOENT" });
});

test("a disk reads small files that share a pack together, and still checks each", async () => {
  const store = b.memoryStore();
  const size = 3000;
  const files = Array.from({ length: 2000 }, (_, i) =>
    new TextEncoder().encode(`${i} `.repeat(size).slice(0, size)),
  );
  const image = packTree({
    type: "directory",
    entries: Object.fromEntries(files.map((data, i) => [`f${i}`, { type: "file", data }] as const)),
  });
  const { built, hash } = await b.build(b.image(b.file(image)), { store });
  const { pack } = built.packs[0]!;

  /** Makes the disk from a store whose copy of the pack is `bytes`, counting reads of it. */
  const make = async (bytes: Blob) => {
    let reads = 0;
    const slice = bytes.slice.bind(bytes);
    bytes.slice = (...range) => {
      const part = slice(...range);
      const read = part.arrayBuffer.bind(part);
      part.arrayBuffer = () => (reads++, read());
      return part;
    };
    const copy = {
      ...store,
      get: async (hash: b.Hash) => (hash === pack ? bytes : store.get(hash)),
    };
    const result = await b.build(b.prebuilt(hash!), { store: copy });
    const disk = await result.disk();
    return { disk, reads };
  };

  const good = new Uint8Array(await (await store.get(pack))!.arrayBuffer());
  const { disk, reads } = await make(new Blob([good]));
  assert.ok(reads <= 3, `${reads} reads`);
  const data = new Uint8Array(disk.capacity);
  await disk.read(0, data);
  for (const file of [files[0]!, files[1234]!, files.at(-1)!])
    assert.ok(Buffer.from(data.buffer).includes(file));

  for (const i of [0, 1234, files.length - 1]) {
    const bad = good.slice();
    const at = Buffer.from(bad.buffer).indexOf(files[i]!);
    assert.ok(at > 0);
    bad[at + size - 1]! ^= 1;
    await assert.rejects(make(new Blob([bad])), /incorrect bytes/);
  }
});
