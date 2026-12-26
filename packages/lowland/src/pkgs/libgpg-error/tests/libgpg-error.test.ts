// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { host } from "../../../build/index.ts";
import { lib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libgpg-error passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libgpg-error-check",
      src: lib.source(pin, {
        patches: [host(new URL("../patches/clone-spawn.patch", import.meta.url))],
      }),
      // t-argparse asks for the name of its user.
      build: `
        echo root:x:0:0:root:/root:/bin/sh >/etc/passwd
        ./configure --disable-doc
        make -j"$CORES" SUBDIRS="m4 src"
        make -C tests check >"$out/log" 2>&1 || { cat "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.deepEqual(log.match(/^FAIL.*/gm) ?? [], []);
  assert.match(log, /^All 14 tests passed$/m);
});
