// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, host, merge, tree } from "../../../build/index.ts";
import { busybox, glib, lib, pkgconf } from "../../index.ts";

test("glib calls back, starts programs and runs threads", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "glib-test",
    root: merge(
      lib.seed,
      lib.install(glib().dev, pkgconf()),
      tree({ "/glib.c": host(new URL("./glib.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: ["sh", "-ec", "cc -o /out /glib.c $(pkgconf --cflags --libs --static gio-unix-2.0)"],
  });
  const root = tree({ "/": lib.install(busybox()), "/usr/bin/glib-test": program });
  const guest = await boot(t, root, options, { cpus: 2 });
  const log = await guest.sh("glib-test --tap");
  assert.match(log, /^1\.\.5$/m);
  assert.equal(log.match(/^ok /gm)?.length, 5, log);
});

test("gio copies a file, and gsettings changes a setting", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), glib()), options, { cpus: 2 });
  await guest.fs.writeTextFile("/tmp/a.txt", "text\n");
  await guest.sh("gio copy a.txt b.txt");
  assert.equal(await guest.text(["gio", "cat", "b.txt"]), "text\n");
  assert.match(await guest.text(["gio", "info", "b.txt"]), /standard::size: 5\n/);

  await guest.fs.writeTextFile(
    "/tmp/test.gschema.xml",
    `<schemalist>
      <schema id="test.app" path="/test/app/">
        <key name="count" type="i"><default>1</default></key>
      </schema>
    </schemalist>`,
  );
  await guest.sh("glib-compile-schemas --strict .");
  const env = { GSETTINGS_SCHEMA_DIR: "/tmp", GSETTINGS_BACKEND: "memory" };
  const get = await guest.run(["gsettings", "get", "test.app", "count"], { env });
  assert.equal(new TextDecoder().decode(get.stdout), "1\n");
  const set = await guest.run(["gsettings", "set", "test.app", "count", "2"], { env });
  assert.ok(set.status.success, new TextDecoder().decode(set.stderr));
});
