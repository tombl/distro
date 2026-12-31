// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { type Artifact, build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, sqlite3, zlib } from "../../index.ts";

/** Builds in one store, reporting the labels of steps that ran. */
async function setup(t: TestContext) {
  const { options } = await fixture(t);

  return async (artifact: Artifact) => {
    const ran: string[] = [];
    const result = await build(artifact, {
      ...options,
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
  const first = await run(sqlite3());

  await t.test("development files have their own output", async () => {
    const { result: dev, ran } = await run(sqlite3().dev);
    assert.deepEqual(ran, []);
    for (const path of [
      "/usr/include/sqlite3.h",
      "/usr/include/sqlite3ext.h",
      "/usr/lib/libsqlite3.a",
    ]) {
      assert.ok((await dev.read(path)).size > 0, path);
      await assert.rejects(first.result.read(path), /no such file/);
    }
    await assert.rejects(dev.read("/usr/bin/sqlite3"), /no such file/);
  });

  await t.test(
    "the shell runs SQL with only its dependencies in its root, and has zlib",
    async () => {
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
    },
  );

  await t.test("the shell has the features of upstream's own build", async () => {
    const { result } = await run(
      exec({
        label: "sqlite3-features",
        root: sqlite3(),
        argv: [
          "/usr/bin/sqlite3",
          "-bail",
          "/tmp/test.db",
          ".output /out",
          "CREATE TABLE t(i); INSERT INTO t VALUES(6),(7),(100);",
          "SELECT median(i), percentile(i, 100) FROM t;",
          "CREATE VIRTUAL TABLE box USING rtree(id, low, high); INSERT INTO box VALUES(1, 0, 9);",
          "SELECT id FROM box WHERE low < 5 AND high > 5;",
          "CREATE VIRTUAL TABLE words USING fts4(text); INSERT INTO words VALUES('a quick fox');",
          "SELECT text FROM words WHERE words MATCH 'fox';",
          "SELECT count(*) > 0 FROM sqlite_dbpage;",
          ".recover",
        ],
      }),
    );
    const text = await (await result.read()).text();
    assert.ok(text.startsWith("7.0|100.0\n1\na quick fox\n1\n"), text);
    assert.match(text, /^INSERT OR IGNORE INTO 't'.*100/m);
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
    assert.equal(again.result.hash, first.result.hash);

    const rebuilt = zlib({ env: { UNUSED: "force a fresh zlib build" } });
    const warm = await run(sqlite3({ zlib: rebuilt }));
    assert.deepEqual(warm.ran, ["zlib-1.3.1"]);
    assert.equal(warm.result.hash, first.result.hash);
  });
});

test("the shell edits lines and recalls them", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, sqlite3(), options);
  const shell = await guest.spawn(["sqlite3"], { env: { TERM: "xterm" }, terminal: true });
  const screen = new Screen(shell);
  const type = async (keys: string) => {
    await screen.expect(/sqlite> $/);
    await screen.type(keys);
  };
  // Two DELs erase "99".
  await type("SELECT 6*799\x7f\x7f;\n");
  await screen.expect(/^42\r$/m);
  // Ctrl-A and Ctrl-D delete the "x" at the start of the line.
  await type("xSELECT 5*5;\x01\x04\n");
  await screen.expect(/^25\r$/m);
  // The up arrow brings the last line back.
  await type("\x1b[A\n");
  await screen.expect(/^25\r$/m);
  await type(".quit\n");
  await screen.ended;
  assert.equal((await shell.status).code, 0, screen.output);
});
