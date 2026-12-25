// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, rlwrap } from "../../index.ts";

test("rlwrap edits lines for a command", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), rlwrap()), options);
  const run = async (...argv: string[]) => {
    const child = await guest.spawn(["rlwrap", ...argv], {
      env: { TERM: "xterm", HOME: "/tmp" },
      terminal: { rows: 24, columns: 80 },
    });
    return { child, screen: new Screen(child) };
  };

  await t.test("cat gets the edited line, and history", async () => {
    const { child, screen } = await run("-H", "/tmp/history", "cat");
    // Left and "l" make this hello. Up brings it back, to change its end.
    await screen.type("helo\x02l\n");
    await screen.expect(/hello\s+hello\r/);
    await screen.type("\x1b[A\x7fO\n");
    await screen.expect(/hellO\s+hellO\r/);
    await screen.type("\x04");
    assert.equal((await child.status).code, 0);
    await screen.ended;
    assert.equal(await guest.fs.readTextFile("/tmp/history"), "hello\nhellO\n");
  });

  await t.test("the command has a terminal of its own, and TERM", async () => {
    const { child, screen } = await run(
      "-t",
      "dumb",
      "sh",
      "-c",
      "echo $TERM; stty size </dev/tty",
    );
    await screen.expect(/dumb\r/);
    await screen.expect(/24 80\r/);
    assert.equal((await child.status).code, 0);
  });

  await t.test("says when there's no such command", async () => {
    const { child, screen } = await run("missing");
    await screen.expect(/Cannot execute missing: No such file or directory/);
    assert.notEqual((await child.status).code, 0);
  });
});
