// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { lib, numpy } from "../../index.ts";

test("NumPy computes, factors matrices, transforms, and draws the usual random numbers", async (t) => {
  const { options } = await fixture(t);
  const root = merge(
    lib.install(numpy()),
    tree({ "/arrays.py": host(new URL("arrays.py", import.meta.url)) }),
  );
  const guest = await boot(t, root, options, { cpus: 2 });
  assert.equal(await guest.text(["python3", "/arrays.py"]), `numpy ${numpy().version}\n`);
});
