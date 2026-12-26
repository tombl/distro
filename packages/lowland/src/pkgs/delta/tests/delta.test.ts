// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, delta, git, lib } from "../../index.ts";

test("delta shows differences between files and in Git", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), delta(), git()), options, { cpus: 2 });
  assert.equal(await guest.text(["delta", "--version"]), "delta 0.25.0\n");
  await guest.sh("mkdir -p /root; echo tracked > old; echo changed > new");
  const { status, stdout } = await guest.run(["delta", "--paging=never", "old", "new"], {
    cwd: "/tmp",
  });
  // As diff does when files differ.
  assert.equal(status.code, 1);
  assert.match(new TextDecoder().decode(stdout), /changed/);

  assert.match(
    await guest.sh(`
      git init -q repo && cd repo
      git config user.name Test && git config user.email test@example.com
      git config core.pager 'delta --paging=never --line-numbers'
      echo 'let old = 1;' > main.js
      git add . && git commit -qm initial
      echo 'let new = 1;' > main.js
      git --paginate diff --color=always
    `),
    /main\.js[\s\S]*old[\s\S]*new/,
  );

  // In a terminal, Git starts delta, which starts less.
  await guest.sh("cd repo; git config core.pager delta; seq 1 200 | sed 's/^/line/' > main.js");
  const diff = await guest.spawn(["git", "diff"], {
    cwd: "/tmp/repo",
    env: { TERM: "xterm-256color" },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(diff);
  await screen.expect(/main\.js[\s\S]*let old[\s\S]*line10\b/);
  await screen.type("q");
  assert.ok((await diff.status).success);
  assert.doesNotMatch(screen.output, /line150/);
  await guest.sh("cd repo; echo 'let new = 1;' > main.js");

  // It keeps comments in an SQLite database.
  await guest.sh(
    "cd repo; echo 'A better name' | delta tui threads comment --workspace --path main.js --line 1",
  );
  assert.match(
    await guest.sh("cd repo; delta tui threads show --workspace"),
    /main\.js[\s\S]*let new = 1;[\s\S]*A better name/,
  );
});
