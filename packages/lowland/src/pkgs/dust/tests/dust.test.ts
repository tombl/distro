// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, dust, lib } from "../../index.ts";

test("dust shows what uses the space in a directory", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), dust()), options, { cpus: 2 });
  assert.equal(await guest.text(["dust", "--version"]), "Dust 1.2.8\n");
  await guest.sh(`
    mkdir -p /root work/large work/small
    head -c 300000 /dev/zero > work/large/file
    head -c 1000 /dev/zero > work/small/file
  `);
  const lines = (await guest.sh("dust --apparent-size --no-colors -d 1 work")).trim().split("\n");
  // The largest is at the bottom, above their directory.
  assert.match(lines.at(-1)!, /^ *29\dKi .* work\b/);
  assert.match(lines.at(-2)!, /^ *29\dKi .* large\b/);
});
