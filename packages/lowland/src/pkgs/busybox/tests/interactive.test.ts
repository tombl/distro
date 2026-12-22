// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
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
