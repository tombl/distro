// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { less } from "../../index.ts";

const numbers = Array.from({ length: 100 }, (_, i) => `${i + 1}\n`).join("");

test("less pages through a file", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, less(), options);
  assert.match(await guest.text(["less", "--version"]), /^less 668 /);
  await guest.fs.writeTextFile("/tmp/numbers", numbers);

  await t.test("copies it when there's no terminal", async () => {
    assert.equal(await guest.text(["less", "numbers"]), numbers);
  });

  await t.test("shows a screen at a time, and searches", async () => {
    const terminal = { rows: 24, columns: 80 };
    const child = await guest.spawn(["less", "numbers"], {
      cwd: "/tmp",
      env: { TERM: "xterm" },
      terminal,
    });
    const screen = new Screen(child);
    await screen.expect(/\b23\r?\n.*numbers/);
    assert.doesNotMatch(screen.output, /\n24\r/);
    // A signal leaves a pending read with siglongjmp(). On any Linux, less
    // misses one that arrives between showing its prompt and that read.
    while (!/\) S /.test(await guest.fs.readTextFile(`/proc/${child.pid}/stat`)));
    await child.resize({ rows: 12, columns: 80 });
    await screen.expect(/\b11\r?\n/);
    await screen.type("/^50\n");
    await screen.expect(/50[^]*60/);
    await screen.type("G");
    await screen.expect(/100\r?\n[^]*END/);
    await screen.type("q");
    assert.equal((await child.status).code, 0);
    await screen.ended;
  });
});
