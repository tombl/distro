// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, host, merge, tree } from "../../../build/index.ts";
import { lib, ncurses, readline } from "../../index.ts";

test("a program edits lines on a terminal", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "readline-link",
    root: merge(
      lib.seed,
      readline(),
      tree({ "/echo.c": host(new URL("./echo.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: "cc -Wall -Wextra -Werror -o /out /echo.c -lreadline -lncursesw".split(" "),
  });
  const guest = await boot(t, merge(ncurses(), tree({ "/echo": program })), options);
  const type = async (input: string) => {
    const child = await guest.spawn(["/echo"], { env: { TERM: "xterm" }, terminal: true });
    const screen = new Response(child.stdout).text();
    const keys = child.stdin.getWriter();
    await keys.write(new TextEncoder().encode(input));
    assert.equal((await child.status).code, 0, await screen);
    return /GOT(.*?)\r?\n/.exec(await screen)?.[1];
  };
  // Two DELs erase "XY".
  assert.equal(await type("abcXY\x7f\x7fZ\n"), "[abcZ]");
  // Ctrl-G leaves a pending command with siglongjmp(). Ctrl-U clears the line.
  assert.equal(await type("discarded\x07\x15survived\n"), "[survived]");
});
