// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, ianaEtc, lib } from "../../index.ts";

test("programs know network services by name", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), ianaEtc()), options);
  await guest.spawn(["nc", "-l", "-p", "8080"]);
  await guest.listening(8080);
  assert.match(await guest.sh("netstat -lt"), /:http-alt\s/);
  assert.match(await guest.fs.readTextFile("/etc/protocols"), /^tcp\s+6\s/m);
});
