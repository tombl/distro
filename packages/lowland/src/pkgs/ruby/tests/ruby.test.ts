// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { lib, ruby } from "../../index.ts";

test("ruby", async (t) => {
  const { options } = await fixture(t);
  const file = (name: string) => host(new URL(name, import.meta.url));
  const root = merge(
    lib.install(ruby()),
    tree({ "/gc.rb": file("gc.rb"), "/programs.rb": file("programs.rb") }),
  );
  const guest = await boot(t, root, options, { cpus: 2 });

  await t.test("runs programs, gems, processes, threads and fibers", async () => {
    assert.equal(await guest.text(["ruby", "/programs.rb"]), "ok\n");
  });

  // -W0: ractors warn that they are experimental.
  await t.test("collects and moves garbage at every allocation", async () => {
    assert.equal(await guest.text(["ruby", "-W0", "/gc.rb"]), "ok\n");
  });
});
