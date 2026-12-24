// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { build, file, memoryStore, union } from "../../packages/lowland/src/build/index.ts";
import { apk } from "./apk.ts";
import { members } from "./archive.ts";

function entry(path: string, text: string, type = "0", target = "") {
  const header = Buffer.alloc(512);
  header.write(path);
  header.write("0000755", 100);
  header.write(Buffer.byteLength(text).toString(8).padStart(11, "0"), 124);
  header.fill(" ", 148, 156);
  header.write(type, 156);
  header.write(target, 157);
  header.write(
    header
      .reduce((n, b) => n + b, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148,
  );
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(text) / 512) * 512);
  body.write(text);
  return Buffer.concat([header, body]);
}

const fixture = (...entries: Buffer[]) =>
  file(
    Buffer.concat([
      gzipSync(entry(".SIGN.RSA.example", "sig")),
      gzipSync(entry(".post-install", "exit 1")),
      gzipSync(Buffer.concat(entries)),
    ]),
  );

test("only the data member is unpacked and no command runs", async () => {
  const root = apk(
    fixture(
      entry("bin/hello", "hi"),
      entry("bin/same", "", "1", "bin/hello"),
      entry("bin/alias", "", "2", "hello"),
    ),
  );
  const result = await build(root, {
    store: memoryStore(),
    onStep: () => assert.fail("unexpected exec"),
  });
  assert.equal(await (await result.read("bin/same")).text(), "hi");
  await assert.rejects(result.read(".post-install"), /no such file/);
  await assert.rejects(result.read("bin/alias"), /not a file/);
});

test("package conflicts and traversal through a symlink fail", async () => {
  const store = memoryStore();
  const first = apk(fixture(entry("bin/hello", "one")));
  const second = apk(fixture(entry("bin/hello", "two")));
  await assert.rejects(build(union(first, second), { store }), /hello/);
  for (const bad of [
    fixture(entry("../escape", "")),
    fixture(entry("bin", "", "2", "/"), entry("bin/escape", "")),
  ])
    await assert.rejects(build(apk(bad), { store }), /invalid path|bad parent/);
});

test("reject a corrupted member even when another member follows it", () => {
  const bad = gzipSync("bad");
  bad[bad.length - 8] = bad[bad.length - 8]! ^ 1;
  assert.throws(() => members(Buffer.concat([bad, gzipSync("later")])), /bad gzip trailer/);
});
