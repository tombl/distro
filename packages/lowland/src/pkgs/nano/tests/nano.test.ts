// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { nano } from "../../index.ts";

test("nano edits a file, and saves it", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, nano(), options);
  assert.match(await guest.text(["nano", "--version"]), /GNU nano, version 9\.4/);

  await guest.fs.writeTextFile("/tmp/notes", "first\nsecond\nthird\n");
  const child = await guest.spawn(["nano", "notes"], {
    cwd: "/tmp",
    env: { TERM: "xterm", LANG: "C.UTF-8" },
    terminal: true,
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

test("nano sorts and deduplicates the words from the spell checker", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, nano(), options);
  // Report every word, one per line. Nano pipes this through sort and uniq.
  await guest.fs.writeTextFile("/usr/bin/spell", "#!/bin/sh\ncat\n", { mode: 0o755 });
  await guest.fs.writeTextFile("/tmp/words", "typo\nerrror\ntypo\n");
  const child = await guest.spawn(["nano", "/tmp/words"], {
    env: { TERM: "xterm" },
    terminal: true,
  });
  const screen = new Screen(child);
  await screen.expect(/Exit/);
  await screen.type("\x14\x14");
  await screen.expect(/Edit a replacement: errror/);
  await screen.type("\r");
  await screen.expect(/typo/);
  await screen.type("\r");
  await screen.expect(/Finished checking spelling/);
  await screen.type("\x18");
  assert.equal((await child.status).code, 0);
  await screen.ended;
});
