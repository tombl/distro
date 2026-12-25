// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { guest_test, type TestGuest } from "../../test/guest.ts";

/** Fails unless the guest has the host's time. */
async function assert_same_time(guest: TestGuest) {
  const before = Date.now();
  await guest.fs.writeFile("/tmp/now", new Uint8Array());
  const time = (await guest.fs.stat("/tmp/now")).mtime!.getTime();
  const after = Date.now();
  // Linux takes a file's time from its last tick, and there are 100 a second.
  assert.ok(before - 50 <= time && time <= after + 5, `${time} is outside ${before} to ${after}`);
}

const slept_at = Number(process.env["SLEEP_AT"]);

if (slept_at) {
  guest_test("a guest's clock catches up after its host slept", async (_t, fixture) => {
    const guest = await fixture.spawn();
    await assert_same_time(guest);
    assert.ok(Date.now() < slept_at, "the host slept before the guest was ready");
    while (Date.now() < slept_at) await new Promise((resolve) => setTimeout(resolve, 100));
    for (let i = 0; ; i++) {
      try {
        return await assert_same_time(guest);
      } catch (error) {
        if (i === 50) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  });
} else {
  guest_test("a guest's clock starts at the host's time", async (_t, fixture) => {
    await assert_same_time(await fixture.spawn());
  });

  test("a guest's clock catches up after its host slept", async () => {
    const sleep = new URL("../../test/host-sleep.ts", import.meta.url).href;
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    await promisify(execFile)(
      process.execPath,
      ["--import", sleep, fileURLToPath(import.meta.url)],
      { env: { ...env, SLEEP_AT: String(Date.now() + 15_000) }, timeout: 60_000 },
    );
  });
}
