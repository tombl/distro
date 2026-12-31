// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, tzdata } from "../../index.ts";

test("programs know time zones by name, with their daylight saving time", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), tzdata()), options);
  const date = (zone: string, seconds: number) =>
    guest.sh(`TZ=${zone} date -d @${seconds} '+%F %T %Z'`);
  assert.equal(await date("America/New_York", 1767225600), "2025-12-31 19:00:00 EST\n");
  assert.equal(await date("America/New_York", 1782864000), "2026-06-30 20:00:00 EDT\n");
  assert.equal(await date("Asia/Kathmandu", 1767225600), "2026-01-01 05:45:00 +0545\n");
  // An old name of the first.
  assert.equal(await date("US/Eastern", 1767225600), "2025-12-31 19:00:00 EST\n");
});
