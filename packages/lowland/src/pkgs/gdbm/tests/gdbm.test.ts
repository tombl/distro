// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, gdbm, lib } from "../../index.ts";

test("gdbm keeps a database in a file", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), gdbm()), options);

  await t.test("that gdbmtool changes and looks things up in", async () => {
    await guest.text(["gdbmtool", "--newdb", "colours", "store", "sky", "blue"]);
    await guest.text(["gdbmtool", "colours", "store", "grass", "green"]);
    assert.equal(await guest.text(["gdbmtool", "colours", "fetch", "sky"]), "blue\n");
    await guest.text(["gdbmtool", "colours", "delete", "sky"]);
    assert.match(await guest.text(["gdbmtool", "colours", "count"]), /\b1 item/);
  });

  await t.test("with thousands of entries, and copies them through text", async () => {
    await guest.sh(`seq 5000 | sed 's/.*/store key& value&/' | gdbmtool -n numbers
gdbm_dump numbers numbers.txt
gdbm_load numbers.txt copy`);
    assert.equal(await guest.text(["gdbmtool", "copy", "fetch", "key4321"]), "value4321\n");
    assert.match(await guest.text(["gdbmtool", "copy", "count"]), /\b5000 items/);
  });

  await t.test("and runs shell commands in between", async () => {
    assert.equal(
      await guest.sh("printf '%s\\n' '! echo $((6 * 7))' 'fetch grass' | gdbmtool colours"),
      "42\ngreen\n",
    );
    assert.match(
      await guest.sh("echo '! exit 3' | gdbmtool colours 2>&1"),
      /command failed with status 3/,
    );
  });
});
