// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { Screen } from "../../../../test/guest/screen.ts";
import { mc } from "../../index.ts";

test("mc runs commands in its shell, copies a file, and quits", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, mc(), options, { cpus: 2 });
  // Its shell is in a terminal of its own.
  await guest.sh(
    "mkdir -p /dev/pts from to; mount -t devpts devpts /dev/pts; echo hello >from/file",
  );
  const child = await guest.spawn(["mc", "/tmp/from", "/tmp/to"], {
    env: { TERM: "xterm-256color", SHELL: "/bin/sh", HOME: "/tmp", LANG: "C.UTF-8" },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(child);
  await screen.expect(/Quit/);

  // The same shell runs both, so it still has the variable. mc drops keys typed
  // while a command runs, on any system, so wait for it to draw its panels again.
  await screen.type("x=5\r");
  await screen.expect(/Quit/);
  await screen.type("echo $x >/tmp/x\r");
  await screen.expect(/Quit/);
  assert.equal(await guest.fs.readTextFile("/tmp/x"), "5\n");

  // Down, from the parent directory to the file, then F5.
  await screen.type("\x1bOB");
  await screen.type("\x1b[15~");
  await screen.expect(/Copy file "file"/);
  await screen.type("\r");
  await guest.sh("until test -s to/file; do sleep 0.1; done");
  assert.equal(await guest.fs.readTextFile("/tmp/to/file"), "hello\n");

  await screen.type("\x1b[21~"); // F10
  assert.equal((await child.status).code, 0, screen.output);
});
