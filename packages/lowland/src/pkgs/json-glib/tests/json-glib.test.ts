// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { busybox, glib, jsonGlib, lib, meson } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("json-glib checks and formats JSON", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), jsonGlib()), options);
  await guest.fs.writeTextFile("/tmp/good.json", '{"b":[1,2.5,null],"a":"é"}');
  await guest.fs.writeTextFile("/tmp/bad.json", '{"b":[1,}');
  await guest.text(["json-glib-validate", "good.json"]);
  assert.deepEqual(JSON.parse(await guest.text(["json-glib-format", "--prettify", "good.json"])), {
    b: [1, 2.5, null],
    a: "é",
  });
  const { status } = await guest.run(["json-glib-validate", "/tmp/bad.json"]);
  assert.equal(status.code, 1);
});

test("json-glib passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "json-glib-check",
      buildDeps: [glib().dev, meson()],
      build: `
        meson setup build --buildtype=plain \
          -Dintrospection=disabled -Ddocumentation=disabled -Dnls=disabled
        meson test -C build >"$out/log" 2>&1 || { cat build/meson-logs/testlog.txt; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /^Ok: +17\b/m);
  assert.match(log, /^Fail: +0\b/m);
});
