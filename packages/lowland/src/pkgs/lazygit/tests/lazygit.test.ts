// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { lazygit } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("lazygit stages and commits a file", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lazygit(), options, { cpus: 2 });
  await guest.fs.writeTextFile(
    "/tmp/.gitconfig",
    "[user]\nname = Test\nemail = test@example.com\n[init]\ndefaultBranch = main\n",
  );
  await guest.sh(`export HOME=/tmp
    git init -q repo && cd repo
    echo one > first.txt && git add . && git commit -qm 'the first commit'
    echo two > second.txt
    mkdir -p /tmp/config && echo 'disableStartupPopups: true' > /tmp/config/config.yml`);
  assert.match(
    await guest.sh("export HOME=/tmp; cd repo; lazygit --version"),
    new RegExp(`, version=${pin.version},`),
  );

  const child = await guest.spawn(["lazygit"], {
    cwd: "/tmp/repo",
    env: { TERM: "xterm-256color", HOME: "/tmp", CONFIG_DIR: "/tmp/config", SHELL: "/bin/sh" },
    terminal: { rows: 40, columns: 120 },
  });
  const screen = new Screen(child);
  await screen.expect(/second\.txt/);
  await screen.type(" ");
  await screen.expect(/A[^a-z]*second\.txt/);
  await screen.type("c");
  await screen.expect(/Commit summary/);
  await screen.type("the second commit");
  await screen.type("\r");
  await screen.expect(/the second commit/);
  await guest.sh(`export HOME=/tmp; cd repo
    until git log -1 --format=%s | grep -qx 'the second commit'; do sleep 0.2; done
    test -z "$(git status --porcelain)"`);
  await screen.type("q");
  assert.equal((await child.status).code, 0);
});
