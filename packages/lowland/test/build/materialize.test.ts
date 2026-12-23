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
