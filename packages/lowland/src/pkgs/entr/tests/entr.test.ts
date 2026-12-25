// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { bash, busybox, entr, file, gawk, git, lib, vim } from "../../index.ts";
import { patches } from "../recipe.ts";
import pin from "../source.json" with { type: "json" };

test("entr passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "entr-check",
      src: lib.source(pin, { patches }),
      buildDeps: [bash(), file(), gawk(), git(), vim()],
      // Without the one test that needs tmux: see below. There is no getconf.
      build: `
        ./configure
        make CFLAGS=-O2
        sed -i -e 's/git vim tmux/git vim/; s/$(getconf PATH_MAX $tmp)/4096/' \\
          -e '/^try "spacebar triggers utility"/,/kill-session/d' system_test.sh
        HOME=/tmp bash system_test.sh >"$out/log" 2>&1 || { cat "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /^53 tests PASSED$/m);
});

test("entr runs a command when a file changes or a key is pressed", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), entr()), options);
  await guest.fs.writeTextFile("/tmp/notes", "one\n");
  const child = await guest.spawn(["sh", "-c", "echo notes | entr -p wc -c /_"], {
    cwd: "/tmp",
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(child);
  // It ignores what happens as it starts, and just after it has run the command,
  // so upstream's tests wait as well.
  while (!(await guest.sh("grep -l inotify /proc/[0-9]*/fdinfo/* 2>/dev/null || true"))) {}
  await setTimeout(500);
  await guest.fs.writeTextFile("/tmp/notes", "one\ntwo\n");
  await screen.expect(/8 notes/);
  await setTimeout(500);
  await screen.type(" ");
  await screen.expect(/8 notes/);
  await screen.type("q");
  assert.equal((await child.status).code, 0);
});
