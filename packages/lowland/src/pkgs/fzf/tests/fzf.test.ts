// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, fzf, lib } from "../../index.ts";

test("fzf finds lines and files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), fzf()), options, { cpus: 2 });
  assert.match(await guest.text(["fzf", "--version"]), /^0\.76\b/);
  assert.equal(
    await guest.sh("printf 'alpha\\nneedle\\nomega\\nnew edges\\n' | fzf --filter=nedl"),
    "needle\n",
  );

  await guest.sh("mkdir -p work/deep; echo inside > work/deep/target.txt; touch work/other.txt");
  const start = async (command: string) => {
    const child = await guest.spawn(["sh", "-c", command], {
      cwd: "/tmp/work",
      env: { TERM: "xterm", SHELL: "/bin/sh" },
      terminal: { rows: 24, columns: 80 },
    });
    return { child, screen: new Screen(child) };
  };

  // Without input it lists files itself, and it starts a shell for a preview.
  await t.test("chooses a file on a terminal", async () => {
    const { child, screen } = await start("fzf --preview 'cat {}' > ../chosen");
    await screen.expect(/2\/2/);
    await screen.type("targ");
    await screen.expect(/1\/2/);
    await screen.expect(/inside/);
    await screen.type("\r");
    assert.equal((await child.status).code, 0);
    assert.equal(await guest.fs.readTextFile("/tmp/chosen"), "deep/target.txt\n");
  });

  await t.test("reads a pipe, and stops at Escape", async () => {
    const { child, screen } = await start("seq 1000 | fzf");
    await screen.expect(/1000\/1000/);
    await screen.type("\x1b");
    assert.equal((await child.status).code, 130);
  });
});
