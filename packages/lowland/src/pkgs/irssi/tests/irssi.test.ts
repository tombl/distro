// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { Screen } from "../../../../test/guest/screen.ts";
import { busybox, irssi, lib } from "../../index.ts";

test("irssi connects to a server, chats, and runs a command", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), irssi()), options, { cpus: 2 });
  await guest.sh("ip link set lo up; echo 127.0.0.1 irc.test >/etc/hosts");

  // This test is the server, through nc.
  const server = new Screen(
    await guest.spawn(["nc", "-l", "-p", "6667"], { stdio: ["pipe", "pipe", "null"] }),
  );
  await guest.listening(6667);
  const child = await guest.spawn(["irssi", "--connect", "irc.test", "--nick", "tester"], {
    env: { TERM: "xterm-256color", HOME: "/tmp", LANG: "C.UTF-8" },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(child);
  await server.expect(/CAP LS/);
  await server.type(":irc.test CAP * LS :\r\n");
  await server.expect(/NICK tester\r\nUSER /);
  await server.type(":irc.test 001 tester :Welcome to the test\r\n:irc.test 376 tester :End\r\n");
  await screen.expect(/Welcome to the test/);

  await screen.type("/join #lowland\r");
  await server.expect(/JOIN #lowland\r\n/);
  await server.type(":tester!t@test JOIN #lowland\r\n:irc.test 366 tester #lowland :End\r\n");
  await server.type(":friend!f@test PRIVMSG #lowland :hello tester\r\n");
  await screen.expect(/hello tester/);
  await screen.type("hi there\r");
  await server.expect(/PRIVMSG #lowland :hi there\r\n/);

  await screen.type("/exec echo $((6 * 7)) from a shell\r");
  await screen.expect(/42 from a shell/);
  await screen.type("/quit bye\r");
  await server.expect(/QUIT :bye\r\n/);
  assert.equal((await child.status).code, 0, screen.output);
  server.process.kill();
  await server.ended;
});
