// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, nano } from "../../index.ts";

test("nano edits a file, and saves it", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), nano()), options);
  assert.match(await guest.text(["nano", "--version"]), /GNU nano, version 9\.4/);

  await guest.fs.writeTextFile("/tmp/notes", "first\nsecond\nthird\n");
  const child = await guest.spawn(["nano", "notes"], {
    cwd: "/tmp",
    env: { TERM: "xterm", LANG: "C.UTF-8" },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(child);
  await screen.expect(/Exit[^]*first[^]*second[^]*third/);
  await screen.type("héllo ");
  await screen.expect(/llo/);
  // Search, cut the line it finds, and paste it twice.
  await screen.type("\x06");
  await screen.expect(/Search/);
  await screen.type("third\r");
  await screen.type("\x0b\x15\x15");
  // Write out, under the name it offers.
  await screen.type("\x0f");
  await screen.expect(/Write to File: notes/);
  await screen.type("\r");
  await screen.expect(/Wrote 4 lines/);
  assert.equal(await guest.fs.readTextFile("/tmp/notes"), "héllo first\nsecond\nthird\nthird\n");

  // Insert what a command prints, then have another one sort the lot.
  for (const command of ["echo again", "|sort"]) {
    await screen.type("\x14");
    await screen.expect(/Command to execute/);
    await screen.type(`${command}\r`);
    await screen.expect(/again/);
  }
  await screen.type("\x0f");
  await screen.expect(/Write to File: notes/);
  await screen.type("\r");
  await screen.expect(/Wrote 5 lines/);
  assert.equal(
    await guest.fs.readTextFile("/tmp/notes"),
    "again\nhéllo first\nsecond\nthird\nthird\n",
  );

  await child.resize({ rows: 12, columns: 60 });
  await screen.type("x");
  await screen.type("\x18");
  await screen.expect(/Save modified buffer/);
  await screen.type("n");
  assert.equal((await child.status).code, 0);
  await screen.ended;
  assert.equal(
    await guest.fs.readTextFile("/tmp/notes"),
    "again\nhéllo first\nsecond\nthird\nthird\n",
  );
});
