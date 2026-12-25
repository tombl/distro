// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, hyperfine, lib } from "../../index.ts";

test("hyperfine times commands and compares them", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), hyperfine()), options);
  assert.equal(await guest.text(["hyperfine", "--version"]), "hyperfine 2.0.0\n");
  await guest.sh(`
    hyperfine --runs 2 --export-json times.json 'sleep 0.1' 'sleep 0.3' > report
  `);
  const { results } = JSON.parse(await guest.fs.readTextFile("/tmp/times.json"));
  const [short, long] = results;
  assert.deepEqual([short.command, short.measurements.length], ["sleep 0.1", 2]);
  const [first, second] = [short, long].map(({ summary }) => summary.time_wall_clock.mean);
  assert.ok(first > 0.1 && second > 0.3 && first < second);
  assert.match(
    await guest.fs.readTextFile("/tmp/report"),
    /Benchmark 2: sleep 0\.3 [\s\S]*Wall Time .*x slower/,
  );
});
