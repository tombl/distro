// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox } from "../../index.ts";

test("commands work on files, pipes and time", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, busybox(), options);
  await guest.sh(`
    mkdir files
    printf '%s\\n' content > files/source
    cp files/source files/copy
    read -r content < files/copy
    [ "$content" = content ]
    rm files/source files/copy
    [ ! -e files/source ]
    printf '%s\\n' pipeline | grep -qx pipeline
  `);
  await guest.sh("time -o time-output true; grep -q ^real time-output");
  assert.equal(await guest.sh("time -o time-output sh -c 'exit 7' || echo $?"), "7\n");
  assert.match(
    await guest.sh("printf '%s\\n' timestamped | ts -s"),
    /^\d\d:\d\d:\d\d timestamped\n$/,
  );
});
