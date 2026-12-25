// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { seed } from "../index.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";

test("a test's guest has a writable root of its own", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, seed, options);
  assert.equal(await guest.sh("echo x >/usr/new; cat /usr/new"), "x\n");
  assert.equal(await guest.sh("stat -c %a /tmp"), "1777\n");
  await assert.rejects(guest.sh("echo lost; false"), /exited 1\nlost/);
  const child = await guest.spawn(["cat"], { stdio: ["null", "pipe", "pipe"] });
  assert.equal(await new Response(child.stdout).text(), "");
  assert.ok((await child.status).success);
});

test("a process can have a terminal, which can be resized and used again", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, seed, options);
  const script = "tty; stty size; read line; echo got $line; stty size; exit 3";
  const child = await guest.spawn(["sh", "-c", script], { terminal: { rows: 30, columns: 90 } });

  const decoder = new TextDecoder();
  const reader = child.stdout.getReader();
  let shown = "";
  const until = async (text: string) => {
    while (!shown.includes(text)) {
      const { done, value } = await reader.read();
      assert.ok(!done, shown);
      shown += decoder.decode(value);
    }
  };
  await until("30 90\r\n");
  await child.resize({ rows: 40, columns: 100 });
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode("hello\r"));
  await until("got hello\r\n40 100\r\n");
  assert.equal((await reader.read()).done, true);
  assert.equal((await child.status).code, 3);

  const next = await guest.spawn(["tty"], { terminal: true });
  assert.match(await new Response(next.stdout).text(), /^\/dev\/pts\/\d+\r\n$/);
});
