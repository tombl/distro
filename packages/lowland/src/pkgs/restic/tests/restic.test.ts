// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, restic } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("restic backs up files and restores them", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), restic()), options, { cpus: 2 });
  assert.match(await guest.text(["restic", "version"]), new RegExp(`^restic ${pin.version} `));
  const run = (script: string) =>
    guest.sh(`export RESTIC_PASSWORD=testing RESTIC_REPOSITORY=/tmp/repo HOME=/tmp\n${script}`);

  await run(`
    mkdir -p original/deep
    seq 200000 > original/numbers
    head -c 3000000 /dev/urandom > original/deep/random
    chmod 640 original/deep/random
    ln -s numbers original/link
    restic init
    restic backup original
  `);
  const summary = async () =>
    JSON.parse((await run("restic backup --json original")).trim().split("\n").at(-1)!);
  // Nothing changed, so it only looks at the files.
  assert.equal((await summary()).files_unmodified, 2);
  await run("echo more >> original/numbers");
  const changed = await summary();
  assert.equal(changed.files_changed, 1);
  assert.ok(changed.data_added < 3_000_000, "stores the unchanged file only once");

  await run(`
    restic restore latest --target recovered
    cmp original/numbers recovered/original/numbers
    cmp original/deep/random recovered/original/deep/random
    test "$(readlink recovered/original/link)" = numbers
    test "$(stat -c %a recovered/original/deep/random)" = 640
    restic check --read-data
  `);
  assert.equal(JSON.parse(await run("restic snapshots --json")).length, 3);
  await run("restic forget --keep-last 1 --prune; restic check");
  assert.equal(JSON.parse(await run("restic snapshots --json")).length, 1);

  await t.test("needs the password", async () => {
    const { status, stderr } = await guest.run(["restic", "-r", "/tmp/repo", "snapshots"], {
      env: { RESTIC_PASSWORD: "wrong", HOME: "/tmp" },
    });
    assert.equal(status.code, 12);
    assert.match(new TextDecoder().decode(stderr), /wrong password/);
  });
});
