// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, nnn } from "../../index.ts";

test("nnn browses a directory, and follows what changes in it", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), nnn()), options);
  await guest.fs.mkdir("/tmp/top/inner", { recursive: true });
  await guest.fs.writeTextFile("/tmp/top/first", "hello\n");
  await guest.fs.writeTextFile("/tmp/top/inner/deep", "x".repeat(5000));
  // A plugin that sends nnn to another directory, through the pipe it gives it.
  await guest.fs.mkdir("/tmp/.config/nnn/plugins", { recursive: true });
  await guest.fs.writeTextFile(
    "/tmp/.config/nnn/plugins/inner",
    '#!/bin/sh\nprintf "0c/tmp/top/inner" >"$NNN_PIPE"\n',
    { mode: 0o755 },
  );

  const child = await guest.spawn(["nnn", "/tmp/top"], {
    env: {
      TERM: "xterm",
      LANG: "C.UTF-8",
      HOME: "/tmp",
      SHELL: "/bin/sh",
      EDITOR: "vi",
      NNN_PLUG: "i:inner",
    },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(child);
  await screen.expect(/inner[^]*first/);

  await t.test("a file made by another program", async () => {
    await guest.fs.writeTextFile("/tmp/top/second", "");
    await screen.expect(/second/);
  });

  await t.test("a command", async () => {
    await screen.type("]cat first >third\r");
    await screen.expect(/'Enter' to continue/);
    assert.equal(await guest.fs.readTextFile("/tmp/top/third"), "hello\n");
    // Then an empty line leaves the prompt.
    await screen.type("\r");
    await screen.expect(/>>>/);
    await screen.type("\r");
    await screen.expect(/third/);
  });

  await t.test("a plugin", async () => {
    await screen.type(";i");
    await screen.expect(/deep/);
  });

  await screen.type("q");
  assert.equal((await child.status).code, 0);
});
