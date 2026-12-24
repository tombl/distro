// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, eza, git, lib } from "../../index.ts";

test("eza lists files with their Git status", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), eza(), git()), options, { cpus: 2 });
  assert.match(await guest.text(["eza", "--version"]), /\bv0\.23\.5\b/);
  await guest.sh(`
    git init -q repo && cd repo
    git config user.name Test && git config user.email test@example.com
    mkdir sub
    echo tracked > tracked
    echo stable > sub/stable
    git add . && git commit -qm initial
    echo modified > tracked
    echo new > untracked
  `);
  assert.equal(
    await guest.text(["eza", "--color=never", "--oneline", "repo"]),
    "sub\ntracked\nuntracked\n",
  );
  const listing = await guest.sh("cd repo; eza --color=never --git -l .");
  assert.match(listing, /^\.rw-r--r-- +9 0 .* -M tracked$/m);
  assert.match(listing, /^\.rw-r--r-- +4 0 .* -N untracked$/m);
  assert.match(listing, /^drwxr-xr-x +- 0 .* -- sub$/m);
  assert.match(await guest.sh("eza --color=never --tree repo/sub"), /^repo\/sub\n└── stable\n$/);
});
