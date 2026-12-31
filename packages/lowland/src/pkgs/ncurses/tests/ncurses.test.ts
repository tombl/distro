// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { build, exec, host, merge, tree } from "../../../build/index.ts";
import { lib, ncurses } from "../../index.ts";

test("a program reads terminal descriptions from the installed database", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "ncurses-link",
    root: merge(
      lib.seed,
      ncurses().dev,
      tree({ "/terminfo.c": host(new URL("./terminfo.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Wextra", "-Werror", "-o", "/out", "/terminfo.c", "-lncursesw"],
  });
  // No TERMINFO: the library has to know where the database is.
  const guest = await boot(t, merge(ncurses(), tree({ "/terminfo": program })), options);
  assert.equal(
    await guest.text(["/terminfo"]),
    `OK linux cols=80
OK vt100 cols=80
OK xterm cols=80
OK xterm-256color cols=80
OK screen cols=80
OK dumb cols=80
`,
  );
});

test("the libraries answer to their usual names", async (t) => {
  const { options } = await fixture(t);
  const result = await build(
    exec({
      label: "ncurses-names",
      root: merge(lib.seed, ncurses().dev),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-euc",
        `for header in curses ncurses ncursesw/curses term termcap panel menu form; do
          printf '#include <stdio.h>\\n#include <%s.h>\\nint main(void) { return 0; }\\n' $header > /tmp/t.c
          cc -o /tmp/t /tmp/t.c -lpanel -lmenu -lform -lncurses
          cc -o /tmp/t /tmp/t.c -lpanelw -lmenuw -lformw -lncursesw
        done
        ncursesw6-config --version > /out`,
      ],
    }),
    options,
  );
  assert.match(await (await result.read()).text(), /^6\.6\./);
});
