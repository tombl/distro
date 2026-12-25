// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, mg } from "../../index.ts";

test("mg edits a file, and sends it through a command", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), mg()), options);
  await guest.fs.writeTextFile("/tmp/notes", "pear\nfig\napple\n");
  const child = await guest.spawn(["mg", "notes"], {
    cwd: "/tmp",
    env: { TERM: "xterm" },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(child);
  await screen.expect(/pear[^]*fig[^]*apple[^]*notes/);
  // Set the mark, go to the end, and sort the region into a window of its own.
  await screen.type("\x00\x1b>\x1b|");
  await screen.expect(/Shell command on region/);
  await screen.type("sort\r");
  await screen.expect(/apple[^]*fig[^]*pear[^]*Shell Command Output/);
  await screen.type("\x1b>plum\r");
  await screen.type("\x18\x13");
  await screen.expect(/Wrote/);
  assert.equal(await guest.fs.readTextFile("/tmp/notes"), "pear\nfig\napple\nplum\n");

  // A listing of the directory comes from ls.
  await screen.type("\x18d");
  await screen.expect(/Dired \(directory\):/);
  await screen.type("\r");
  await screen.expect(/total \d+[^]*notes/);
  await screen.type("\x18\x03");
  assert.equal((await child.status).code, 0);
  await screen.ended;
});
