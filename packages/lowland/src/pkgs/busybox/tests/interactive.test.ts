// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox } from "../../index.ts";

const INPUT = String.raw`printf "%s\n" "$-" >flags
echo recalled >>history
${"\x1b"}[A
sleep 100 &
printf "%s\n" "$!" >job-pid
jobs -l
jobs -p >jobs-before
until read -r _ comm _ </proc/$!/stat && [ "$comm" = "(sleep)" ]; do :; done
kill %1; wait %1; printf "%s\n" "$?" >wait-status
jobs -p >jobs-after
(sleep 1; echo foreground >fg) &
fg %1
printf "%s\n" "$?" >fg-status
exit
`;

// Until a job execs sleep it ignores SIGTERM, like the interactive shell that
// started it, so the script waits for that before the kill. An interactive
// shell forgets a finished job after reporting it at a prompt, so kill and
// wait share a line.
test("an interactive shell has history and job control", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, busybox(), options);
  const shell = await guest.spawn(["sh", "-i"], {
    cwd: "/tmp",
    env: { TERM: "xterm" },
    terminal: true,
  });
  const transcript = new Response(shell.stdout).text();
  const input = shell.stdin.getWriter();
  await input.write(new TextEncoder().encode(INPUT));
  const { code } = await shell.status;
  assert.equal(code, 0, await transcript);

  const read = (name: string) => guest.fs.readTextFile(`/tmp/${name}`);
  const flags = await read("flags");
  assert.ok(flags.includes("i") && flags.includes("m"), flags);
  // The up arrow recalled the command.
  assert.equal(await read("history"), "recalled\nrecalled\n");
  assert.match(await transcript, /Running.*sleep 100/);
  assert.equal(await read("jobs-before"), await read("job-pid"));
  assert.equal(await read("jobs-after"), "");
  assert.equal(await read("wait-status"), "143\n");
  assert.equal(await read("fg"), "foreground\n");
  assert.equal(await read("fg-status"), "0\n");
});

// Terminals wrap a line again when they get narrower, so the shell has to know
// which of its rows the cursor is on. Too many, and it erases the output above.
test("the shell redraws its command after a resize, and nothing above it", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, busybox(), options);
  for (const [length, up] of [
    [79, 1],
    [80, 1],
    [81, 2],
    [120, 2],
  ] as const) {
    const shell = await guest.spawn(["sh", "-i"], {
      env: { TERM: "xterm", PS1: "$ " },
      terminal: { rows: 24, columns: 130 },
    });
    const screen = new Screen(shell);
    await screen.expect(/\$ /);
    const command = `: ${"x".repeat(length - 4)}`;
    await screen.type(command);
    await screen.expect(new RegExp(command));
    await shell.resize({ rows: 24, columns: 40 });
    const [, rows] = await screen.expect(/\x1b\[(\d+)A\r\$ : x/);
    assert.equal(Number(rows), up, `${length} characters`);
    await screen.type("\n");
    await screen.type("exit\n");
    await shell.status;
  }
});

// These do little but start commands, so most keys arrive while one is
// starting. A command that stopped just then used to hang whatever started it.
// Output from a job shows that the keys reach it, and not the shell.
test("Ctrl-Z and Ctrl-C work while a command starts", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, busybox(), options, { cpus: 2 });
  for (const [name, command] of [
    ["the shell", "sh -c 'while :; do busybox echo run; done'"],
    ["find -exec", "find /proc /sys -exec busybox echo run \\; 2>/dev/null"],
  ] as const) {
    await t.test(`from ${name}`, { timeout: 60_000 }, async () => {
      const shell = await guest.spawn(["sh", "-i"], {
        cwd: "/tmp",
        env: { TERM: "xterm", PS1: "ready> " },
        terminal: true,
      });
      const screen = new Screen(shell);
      await screen.expect(/ready> /);
      const line = /^(sh|find) .*\r\n/m;
      await screen.type(`${command}\n`);
      for (let i = 0; i < 40; i++) {
        await screen.expect(line);
        await screen.expect(/^run\r\n/m);
        await screen.type("\x1a");
        await screen.expect(/Stopped[^]*ready> /);
        await screen.type("fg\n");
      }
      for (let i = 0; i < 40; i++) {
        await screen.expect(line);
        await screen.expect(/^run\r\n/m);
        await screen.type("\x03");
        await screen.expect(/ready> /);
        await screen.type(`${command}\n`);
      }
      await screen.expect(line);
      await screen.expect(/^run\r\n/m);
      await screen.type("\x03");
      await screen.expect(/ready> /);
      await screen.type("exit\n");
      await shell.status;
    });
  }
});
