// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, git, jj, lib } from "../../index.ts";

const CONFIG = `
[user]
name = "Test"
email = "test@example.com"
[ui]
paginate = "never"
`;

test("jj tracks changes and works with Git", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), git(), jj()), options, { cpus: 4 });
  assert.equal(await guest.text(["jj", "--version"]), "jj 0.48.0\n");
  await guest.sh("mkdir -p /root/.config/jj");
  await guest.fs.writeTextFile("/root/.config/jj/config.toml", CONFIG);
  const sh = (script: string) => guest.sh(`export HOME=/root; cd /tmp; ${script}`);

  await t.test("changes, history and undo", async () => {
    await sh(`
      jj --quiet git init repo && cd repo
      printf 'one\\ntwo\\n' > file
      jj --quiet commit -m first
      printf 'one\\nTWO\\n' > file
      jj --quiet describe -m second
    `);
    const log = `jj --color=never log --no-graph -r 'all()' -T 'description.first_line() ++ "\\n"'`;
    assert.equal(await sh(`cd repo; ${log}`), "second\nfirst\n\n");
    assert.match(await sh("cd repo; jj --color=never diff --git"), /^-two\n\+TWO$/m);
    await sh("cd repo; jj --quiet squash -m both");
    assert.equal(await sh(`cd repo; ${log}`), "\nboth\n\n");
    await sh("cd repo; jj --quiet undo");
    assert.equal(await sh(`cd repo; ${log}`), "second\nfirst\n\n");
  });

  await t.test("a conflict, and its resolution", async () => {
    await sh(`
      cd repo
      jj --quiet new -m side 'subject(first)'
      printf 'one\\nzwei\\n' > file
      jj --quiet new -m merge 'subject(second)' 'subject(side)'
    `);
    assert.match(await sh("cd repo; jj --color=never status"), /unresolved conflicts[\s\S]*file/);
    assert.match(await sh("cat repo/file"), /<<<<<<<[\s\S]*zwei[\s\S]*>>>>>>>/);
    await sh("cd repo; printf 'one\\nTWO zwei\\n' > file; jj --quiet status > /dev/null");
    assert.doesNotMatch(await sh("cd repo; jj --color=never status"), /conflict/);
  });

  await t.test("push to and clone from Git, which packs what it is sent", async () => {
    await sh(`
      git init -q --bare -b main remote.git
      cd repo
      jj --quiet git remote add origin /tmp/remote.git
      jj --quiet bookmark create main -r @
      jj --quiet git push -b main
      git -C /tmp/remote.git repack -adq && git -C /tmp/remote.git pack-refs --all
      git -C /tmp/remote.git commit-graph write --reachable
      cd .. && jj --quiet git clone --colocate remote.git clone
    `);
    assert.equal(await sh("cat clone/file"), "one\nTWO zwei\n");
    assert.match(await sh("git -C clone log --format=%s main"), /^merge\n/);
  });

  await sh("cd repo; seq 1 200 > long; jj --quiet status > /dev/null");
  for (const [name, ...config] of [["less"], ["the built-in pager", "--config=ui.pager=:builtin"]])
    await t.test(`a long file in ${name}`, { timeout: 60_000 }, async () => {
      const pager = await guest.spawn(
        ["jj", "--config=ui.paginate=auto", ...config, "file", "show", "long"],
        {
          cwd: "/tmp/repo",
          env: { HOME: "/root", TERM: "xterm-256color" },
          terminal: { rows: 24, columns: 80 },
        },
      );
      const screen = new Screen(pager);
      await screen.expect(/\b19\b[\s\S]*\b20\b/);
      await screen.type("q");
      assert.ok((await pager.status).success);
      assert.doesNotMatch(screen.output, /\b150\b/);
    });
});
