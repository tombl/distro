// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { type Artifact, build, exec, host, tree, union } from "../../../build/index.ts";
import { diskStore } from "../../../node/index.ts";
import { lib, sqlite3, zlib } from "../../index.ts";

/** Builds in a store of the test's own, reporting the labels of steps that ran. */
async function setup(t: TestContext) {
  const { options, directory } = await fixture(t);

  return async (artifact: Artifact) => {
    const ran: string[] = [];
    const result = await build(artifact, {
      // A new instance each time, so only what reached the disk is reused.
      ...options,
      store: diskStore(directory),
      onProgress(event) {
        if (event.type !== "done" || event.cached) return;
        ran.push(event.label ?? "");
        t.diagnostic(`${event.label} built in ${Math.round(event.ms)} ms`);
      },
    });
    return { result, ran: ran.sort() };
  };
}

test("SQLite builds from source, runs and stays cached", async (t) => {
  const run = await setup(t);
  const cold = await run(sqlite3());
  assert.deepEqual(cold.ran, ["sqlite3-3.51.0", "unpack", "unpack", "zlib-1.3.1"]);

  await t.test("development files have their own output", async () => {
    const { result: dev, ran } = await run(sqlite3().dev);
    assert.deepEqual(ran, []);
    for (const path of [
      "/usr/include/sqlite3.h",
      "/usr/include/sqlite3ext.h",
      "/usr/lib/libsqlite3.a",
    ]) {
      assert.ok((await dev.read(path)).size > 0, path);
      await assert.rejects(cold.result.read(path), /no such file/);
    }
    await assert.rejects(dev.read("/usr/bin/sqlite3"), /no such file/);
  });

  await t.test("the shell runs SQL with nothing else in its root, and has zlib", async () => {
    const { result } = await run(
      exec({
        label: "sqlite3-shell",
        root: sqlite3(),
        argv: [
          "/usr/bin/sqlite3",
          "-bail",
          "/tmp/test.db",
          ".output /out",
          "CREATE TABLE t(i); INSERT INTO t VALUES(6),(7);",
          "SELECT sqlite_version(), sum(i) FROM t;",
          // sqlar_compress exists only in a shell linked with zlib.
          "SELECT length(sqlar_compress(zeroblob(1024))) < 1024;",
          "SELECT sqlar_uncompress(sqlar_compress(zeroblob(1024)), 1024) = zeroblob(1024);",
        ],
      }),
    );
    assert.equal(await (await result.read()).text(), "3.51.0|13\n1\n1\n");
  });

  await t.test("a program links the static library", async () => {
    const { result } = await run(
      exec({
        label: "sqlite3-link",
        root: union(
          lib.seed,
          sqlite3().dev,
          tree({ "/test/smoke.c": host(new URL("./smoke.c", import.meta.url)) }),
        ),
        env: lib.BUILD_ENV,
        argv: [
          "sh",
          "-ec",
          `cc -Wall -Wextra -Werror -o /tmp/smoke /test/smoke.c -lsqlite3 -lm
/tmp/smoke >/out`,
        ],
      }),
    );
    assert.equal(await (await result.read()).text(), "3.51.0|13\n");
  });

  await t.test("a zlib rebuild with the same output leaves it cached", async () => {
    const again = await run(sqlite3());
    assert.deepEqual(again.ran, []);
    assert.equal(again.result.hash, cold.result.hash);

    const rebuilt = zlib({ env: { UNUSED: "force a fresh zlib build" } });
    const warm = await run(sqlite3({ zlib: rebuilt }));
    assert.deepEqual(warm.ran, ["zlib-1.3.1"]);
    assert.equal(warm.result.hash, cold.result.hash);
  });
});
