// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, zoxide } from "../../index.ts";

test("zoxide goes to the directories used most", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), zoxide()), options);
  assert.equal(await guest.text(["zoxide", "--version"]), "zoxide 0.11.0\n");
  await guest.sh("mkdir -p /root work/project other/project");
  assert.equal(
    await guest.sh(`
      zoxide add /tmp/work/project
      zoxide add /tmp/other/project /tmp/other/project
      zoxide query project
      zoxide query work project
    `),
    "/tmp/other/project\n/tmp/work/project\n",
  );
  // The shell functions people use.
  assert.equal(
    await guest.sh(`
      export _ZO_DOCTOR=0
      eval "$(zoxide init posix --hook prompt)"
      cd /
      z work project
      pwd
    `),
    "/tmp/work/project\n",
  );
});
