// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, host, merge, tree } from "../../../build/index.ts";
import { lib, libffi } from "../../index.ts";

test("libffi calls functions of types it learns at run time", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "libffi-calls",
    root: merge(
      lib.seed,
      libffi(),
      tree({ "/calls.c": host(new URL("./calls.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: ["cc", "-o", "/out", "/calls.c", "-lffi"],
  });
  const guest = await boot(t, tree({ "/calls": program }), options);
  assert.equal(await guest.text(["/calls"]), "calls work\n");

  const { status, stderr } = await guest.run(["/calls", "unknown"]);
  assert.equal(status.signal, 6); // SIGABRT
  assert.match(new TextDecoder().decode(stderr), /can't call function \S+ as d\(ddddd\)/);
});
