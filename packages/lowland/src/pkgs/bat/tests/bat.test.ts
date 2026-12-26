// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { bat, busybox, git, lib } from "../../index.ts";

test("bat shows files, with highlighting and Git changes", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), bat(), git()), options, { cpus: 2 });
  assert.equal(await guest.text(["bat", "--version"]), "bat 0.27.0\n");
  await guest.sh("printf 'fn main() {}\\n' > main.rs");
  assert.equal(await guest.text(["bat", "main.rs"]), "fn main() {}\n");
  // Color 81 is this theme's for keywords.
  assert.match(
    await guest.text(["bat", "--color=always", "--style=plain", "--theme=ansi", "main.rs"]),
    /\x1b\[[\d;]+mfn\x1b\[0m/,
  );

  // The grid's lines are as wide as the terminal.
  const { stdout, status } = await guest.spawn(
    ["bat", "--style=grid", "--paging=never", "main.rs"],
    {
      cwd: "/tmp",
      env: { TERM: "xterm" },
      terminal: { rows: 24, columns: 101 },
    },
  );
  assert.match(await new Response(stdout).text(), /^(\x1b\[[\d;]*m)*─{101}(\x1b\[[\d;]*m)*\r$/m);
  assert.ok((await status).success);

  // A long file opens in less, with the frame intact.
  await guest.sh("seq 1 200 > long");
  const pager = await guest.spawn(["bat", "long"], {
    cwd: "/tmp",
    env: { TERM: "xterm-256color" },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(pager);
  await screen.expect(/─{5}┬─{74}[^]*File: [^]*─{5}┼─{74}[^]* 15\b/);
  await screen.type("q");
  assert.ok((await pager.status).success);
  assert.doesNotMatch(screen.output, / 150\b/);

  // It reads the old file from the repository's pack.
  await guest.sh(`
    git init -q repo && cd repo
    git config user.name Test && git config user.email test@example.com
    printf 'tracked\\nstable\\n' > tracked
    git add . && git commit -qm initial
    git tag packed && git gc -q && git pack-refs --all
    git commit-graph write --reachable
    test -f .git/packed-refs
    test -z "$(find .git/objects/?? -type f)"
    printf 'modified\\nstable\\nadded\\n' > tracked
  `);
  const changes = ["--diff", "--color=never", "--style=changes", "--decorations=always"];
  assert.equal(
    await guest.sh(`cd repo; bat ${changes.join(" ")} tracked`),
    "~ modified\n  stable\n+ added\n",
  );
});
