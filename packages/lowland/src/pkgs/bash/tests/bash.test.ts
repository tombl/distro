// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { bash } from "../../index.ts";

test("bash runs scripts", async (t) => {
  const { options } = await fixture(t);
  const script = host(new URL("./functional.sh", import.meta.url));
  const guest = await boot(t, merge(bash(), tree({ "/functional.sh": script })), options);
  assert.match(await guest.text(["bash", "--version"]), /^GNU bash, version 5\.3\.9\(1\)-release /);

  await t.test("the language, processes, traps and descriptors", async () => {
    const { status, stdout } = await guest.run(["bash", "/functional.sh"]);
    assert.equal(new TextDecoder().decode(stdout), "ok\n");
    assert.equal(status.code, 0);
  });

  // Each of these starts its child another way.
  const cases: [name: string, script: string, output: string][] = [
    ["a command", "/bin/echo hello", "hello\n"],
    ["a command that fails", "/bin/false; echo $?", "1\n"],
    ["a missing command", "missing 2>/dev/null; echo $?", "127\n"],
    ["a substitution", "x=1; y=$(x=2; echo inner); echo $x $y", "1 inner\n"],
    ["a subshell", "x=1; (x=2; echo $x); echo $x", "2\n1\n"],
    ["a subshell in the background", "x=1; (x=2; exit 3) & wait $!; echo $? $x", "3 1\n"],
    ["a builtin in the background", "x=1; x=2 & wait $!; echo $x", "1\n"],
    ["a pipeline", "printf 'b\\na\\n' | sort | while read -r x; do echo $x; done", "a\nb\n"],
    ["a pipeline's status", "set -o pipefail; false | true; echo $?", "1\n"],
    ["a loop in the background", "for i in 1 2; do echo $i; done & wait", "1\n2\n"],
    ["a here-document", "x=1; cat <<EOF\n$x\nEOF", "1\n"],
    ["a here-string", "cat <<<text", "text\n"],
    ["a redirection alone", "</dev/null; echo $?", "0\n"],
    ["a process substitution", "cat <(echo one) <(echo two)", "one\ntwo\n"],
    [
      "a coprocess",
      'coproc { read -r x; echo "got $x"; }; echo it >&"${COPROC[1]}"; cat <&"${COPROC[0]}"',
      "got it\n",
    ],
    ["a parallel pipeline of itself", "seq 3 | bash -c 'mapfile -t x; echo ${x[*]}'", "1 2 3\n"],
    ["a loadable builtin, which can't work", "enable -f /x.so x 2>/dev/null || echo no", "no\n"],
  ];
  for (const [name, script, output] of cases)
    await t.test(`runs ${name}`, async () =>
      assert.equal(await guest.text(["bash", "-c", script]), output),
    );

  await t.test("runs a script that names /bin/bash, and leaves /bin/sh alone", async () => {
    await guest.fs.writeTextFile("/tmp/script", '#!/bin/bash\n[[ $1 == a* ]] && echo "${1^^}"\n', {
      mode: 0o755,
    });
    assert.equal(await guest.text(["./script", "abc"]), "ABC\n");
    assert.match(await guest.sh("readlink /bin/sh"), /busybox/);
  });
});

const PROMPT = { PS1: "$ ", TERM: "xterm" };

test("bash controls jobs and edits lines on a terminal", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, bash(), options);
  const child = await guest.spawn(["bash", "--noprofile", "--norc"], {
    cwd: "/tmp",
    env: PROMPT,
    terminal: true,
  });
  const screen = new Screen(child);
  const run = async (command: string, answer: RegExp) => {
    await screen.type(`${command}\n`);
    await screen.expect(answer);
    await screen.expect(/\$ $/);
  };
  await screen.expect(/\$ $/);
  await run("sleep 100 &", /\[1\] \d+\r\n/);
  await run("jobs", /\[1\]\+ +Running +sleep 100 &\r\n/);
  await run("kill %1; wait $!; echo status $?", /[\r\n]status 143\r\n/);

  await screen.type("sleep 200\n");
  await screen.expect(/sleep 200\r\n/);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await screen.type("\x1a");
  await screen.expect(/Stopped +sleep 200\r\n/);
  await screen.type("fg\n");
  await screen.expect(/[\r\n]sleep 200\r\n/);
  // Bash prints the name before it gives the job the terminal.
  await new Promise((resolve) => setTimeout(resolve, 300));
  await screen.type("\x03");
  await screen.expect(/\$ $/);

  // Two DELs erase "xy", and the up arrow brings a command back.
  await run("echo 'ab'xy\x7f\x7f'c'", /[\r\n]abc\r\n/);
  await run("\x1b[A", /[\r\n]abc\r\n/);
  await screen.type("exit 5\n");
  assert.equal((await child.status).code, 5);
  await screen.ended;
});

// The signal can come while the shell is starting the command, which may not
// exist yet, or not have the terminal yet.
test("Ctrl-C while bash starts a command", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, bash(), options);
  // Competition for the one CPU keeps each command starting for longer.
  const busy = await Promise.all(
    Array.from({ length: 3 }, () => guest.spawn(["sh", "-c", "while :; do :; done"])),
  );

  for (const command of ["sleep 1000", "sleep 1000 | sleep 1000"]) {
    await t.test(`interrupts ${command}`, async () => {
      const child = await guest.spawn(["bash", "--noprofile", "--norc"], {
        env: { ...PROMPT, TERM: "dumb" },
        terminal: true,
      });
      const screen = new Screen(child);
      await screen.expect(/\$ $/);
      for (let round = 0; round < 60; round++) {
        await screen.type(`${command}\n`);
        await screen.expect(/\n/);
        await new Promise((resolve) => setTimeout(resolve, round % 30));
        await screen.type("\x03");
        const [shown] = await screen.expect(/\$ $|command not found\r\n/);
        // Interrupted while it copies the line, Bash runs the rest of it. It
        // does so on any Linux.
        if (shown !== "$ ") {
          await new Promise((resolve) => setTimeout(resolve, 300));
          await screen.type("\x03");
          await screen.expect(/\$ $/);
        }
      }
      // Bash can give up on a command and leave it running.
      assert.equal(await guest.sh("pidof sleep || true"), "");
      await child.close();
      await screen.ended;
    });
  }

  await t.test("interrupts a command of a script that traps SIGINT", async () => {
    let interrupted = 0;
    for (let delay = 0; delay < 20; delay++) {
      const child = await guest.spawn(["bash", "-c", 'trap "exit 3" INT; echo go; sleep 1000'], {
        terminal: true,
      });
      const screen = new Screen(child);
      await screen.expect(/go/);
      await new Promise((resolve) => setTimeout(resolve, delay));
      await screen.type("\x03");
      const late = new Promise((resolve) => setTimeout(resolve, 2_000));
      if (await Promise.race([child.status, late])) interrupted++;
      await child.close();
      await screen.ended;
    }
    // As in any shell, a trap set off just before the child starts waits for
    // the command to end, so allow for the odd one.
    assert.ok(interrupted >= 17, `interrupted only ${interrupted} of 20`);
  });
  await Promise.all(busy.map((child) => child.close()));
});
