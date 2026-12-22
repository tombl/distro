// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, hyperfine, lib } from "../../index.ts";

test("hyperfine times commands and compares them", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), hyperfine()), options);
  assert.equal(await guest.text(["hyperfine", "--version"]), "hyperfine 1.20.0\n");
  await guest.sh(`
    hyperfine --runs 2 --export-json times.json 'sleep 0.1' 'sleep 0.3' > report
  `);
  const { results } = JSON.parse(await guest.fs.readTextFile("/tmp/times.json"));
  const [short, long] = results;
  assert.deepEqual([short.command, short.times.length], ["sleep 0.1", 2]);
  // It takes off the time a shell needs to start, which varies a little.
  assert.ok(short.mean > 0.09 && long.mean > 0.29 && short.mean < long.mean);
  assert.match(await guest.fs.readTextFile("/tmp/report"), /sleep 0\.1 ran\n.* times faster than/);
});
