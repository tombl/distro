// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { zstd } from "../../index.ts";

const numbers = Array.from({ length: 4000 }, (_, i) => `${i + 1}\n`).join("");

test("zstd round-trips data and rejects a damaged stream", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, zstd(), options);
  await guest.fs.writeTextFile("/tmp/data", numbers);
  await guest.text(["zstd", "-q", "data"]);
  const compressed = await guest.fs.readFile("/tmp/data.zst");
  assert.ok(compressed.length < numbers.length / 2);
  assert.equal(await guest.text(["zstd", "-dqc", "data.zst"]), numbers);
  assert.equal(await guest.text(["zstdcat", "data.zst"]), numbers);
  assert.equal(await guest.text(["unzstd", "-qc", "data.zst"]), numbers);

  await guest.fs.writeFile("/tmp/short.zst", compressed.subarray(0, 32));
  const { status } = await guest.run(["zstd", "-dqc", "/tmp/short.zst"]);
  assert.equal(status.code, 1);
});

test("zstd can use the memory its highest levels need", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, zstd(), options);
  // The window, and so the memory, grows with the input.
  const size = 160 * 1024 * 1024;
  await guest.fs.writeFile("/tmp/data", new Uint8Array(size));
  for (const level of [["-21"], ["-22", "--single-thread"]]) {
    await guest.text(["zstd", "-qf", "--ultra", ...level, "data"]);
    await guest.text(["zstd", "-dqf", "data.zst", "-o", "back"]);
    assert.equal((await guest.fs.stat("/tmp/back")).size, size);
  }
});
