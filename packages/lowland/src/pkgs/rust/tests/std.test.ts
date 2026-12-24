// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib } from "../../index.ts";
import { host } from "../../../build/index.ts";

// What an ABI mistake in the port of std or the libc crate breaks first:
// threads, thread-local storage, atomics, timeouts, file metadata, processes.
const program = lib.pkg(() => ({
  name: "rust-smoke",
  version: "0.0.0",
  ...lib.cargo(host(new URL("./std/", import.meta.url))),
}));

test("threads, timeouts, files and processes work in std", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), program()), options, { cpus: 2 });
  assert.equal(await guest.text(["rust-smoke", "--process-exec"]), "EXEC OK");
  assert.match(await guest.text(["rust-smoke", "one", "two", "three"]), /^THREADS OK$/m);
});

test("std starts children while other threads run", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), program()), options, { cpus: 4 });
  const { status, stdout, stderr } = await guest.run(["rust-smoke", "--spawn-from-threads"]);
  const output = new TextDecoder().decode(stdout);
  assert.ok(status.success, output + new TextDecoder().decode(stderr));
  assert.match(output, /^SPAWN OK/m);
});
