// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { btop } from "../../index.ts";

test("btop draws the system's state, and quits", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, btop(), options);
  assert.match(await guest.text(["btop", "--version"]), /1\.4\.7/);
  // It catches an exception from std::stoi() here.
  const { status, stdout, stderr } = await guest.run(["btop", "--update", "fast"]);
  assert.notEqual(status.code, 0);
  assert.match(Buffer.concat([stdout, stderr]).toString(), /Update must be a positive number/);

  const child = await guest.spawn(["btop", "--update", "200"], {
    env: { TERM: "xterm-256color", LANG: "C.UTF-8" },
    terminal: { rows: 40, columns: 120 },
  });
  // It finds itself in /proc.
  let screen = "";
  let quit = false;
  const decoder = new TextDecoder();
  for await (const chunk of child.stdout) {
    screen += decoder.decode(chunk, { stream: true });
    if (quit || !["cpu", "mem", "net", "proc", "btop"].every((name) => screen.includes(name)))
      continue;
    quit = true;
    await child.stdin.getWriter().write(new TextEncoder().encode("q"));
  }
  assert.equal((await child.status).code, 0, screen);
});
