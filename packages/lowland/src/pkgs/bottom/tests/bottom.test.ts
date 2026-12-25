// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { bottom } from "../../index.ts";

test("btm draws the system's state, and quits", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, bottom(), options, { cpus: 2 });
  assert.equal(await guest.text(["btm", "--version"]), "bottom 0.16.0\n");
  const child = await guest.spawn(["btm", "--rate=250ms"], {
    env: { HOME: "/tmp", TERM: "xterm-256color", LANG: "C.UTF-8" },
    terminal: { rows: 40, columns: 120 },
  });
  // It finds itself in /proc.
  let screen = "";
  let quit = false;
  const decoder = new TextDecoder();
  for await (const chunk of child.stdout) {
    screen += decoder.decode(chunk, { stream: true });
    if (quit || !["CPU", "Memory", "Network", "Processes", "btm"].every((s) => screen.includes(s)))
      continue;
    quit = true;
    await child.stdin.getWriter().write(new TextEncoder().encode("q"));
  }
  assert.equal((await child.status).code, 0, screen);
});
