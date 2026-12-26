// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { host } from "../../../build/index.ts";
import { lib, libgpgError } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libassuan passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libassuan-check",
      src: lib.source(pin, {
        patches: [host(new URL("../patches/clone-spawn.patch", import.meta.url))],
      }),
      buildDeps: [libgpgError()],
      // By default, fdpassing serves in a fork() of itself, unless it is on
      // Windows, where it starts itself anew.
      build: `
        sed -i 's/int with_exec = 0;/int with_exec = 1;/' tests/fdpassing.c
        ./configure --disable-doc
        make -j"$CORES" SUBDIRS="m4 src"
        make -C tests check >"$out/log" 2>&1 || { cat "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.deepEqual(log.match(/^FAIL.*/gm) ?? [], []);
  assert.match(log, /^All 4 tests passed$/m);
});
