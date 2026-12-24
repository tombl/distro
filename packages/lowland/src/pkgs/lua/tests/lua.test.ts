// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, host, merge, tree } from "../../../build/index.ts";
import { busybox, lib, lua } from "../../index.ts";

for (const name of ["core", "coroutines", "processes"]) {
  test(`lua ${name}`, async (t) => {
    const { options } = await fixture(t);
    const root = merge(
      // os.execute and io.popen run a shell.
      lib.install(busybox(), lua()),
      tree({
        "/test.lua": host(new URL(`./${name}.lua`, import.meta.url)),
        "/usr/share/lua/5.4/guest_test.lua": file("return { answer = 42 }\n"),
      }),
    );
    const guest = await boot(t, root, options);
    assert.equal(await guest.text(["lua", "/test.lua"]), "ok\n");
  });
}
