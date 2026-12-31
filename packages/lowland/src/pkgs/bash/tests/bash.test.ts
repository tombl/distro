// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { bash } from "../../index.ts";

test("bash understands its language", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, bash(), options);
  assert.match(await guest.text(["bash", "--version"]), /^GNU bash, version 5\.3\.9\(1\)-release /);
  assert.match(await guest.text(["bash", "-c", "echo $BASH_VERSION"]), /^5\.3\.9/);

  const cases: [name: string, script: string, output: string][] = [
    ["for loops", "sum=0; for n in 1 2 3 4; do sum=$((sum + n)); done; echo $sum", "10\n"],
    ["while loops", "n=0; while [[ $n -lt 3 ]]; do ((n += 1)); done; echo $n", "3\n"],
    ["case", "x=banana; case $x in b*n*n*) echo yes ;; *) echo no ;; esac", "yes\n"],
    ["arithmetic", "echo $((6 * 7))", "42\n"],
    ["arrays", "x=(zero one); x[3]=three; echo ${x[0]} ${x[3]} ${#x[@]}", "zero three 3\n"],
    ["maps", "declare -A x=([a]=one [b]=two); echo ${x[a]} ${x[b]}", "one two\n"],
    ["conditions", "x=foobar; [[ $x == f* && $x =~ ^foo ]] && echo yes", "yes\n"],
    ["substitutions", "x=banana; echo ${x//a/A}", "bAnAnA\n"],
    ["printf -v", "printf -v x '%s:%02d' value 7; echo $x", "value:07\n"],
    [
      "functions and local variables",
      `f() { local x=inside; declare -i n=6; n+=1; printf -v result '%s:%d' "$x" "$n"; }
      f; echo $result; [[ ! -v x && ! -v n ]] && echo gone`,
      "inside:7\ngone\n",
    ],
    ["here-documents", "x=42; read -r line <<EOF\nx-$x\nEOF\necho $line", "x-42\n"],
    ["here-strings", 'read -r line <<<"some text"; echo $line', "some text\n"],
    ["traps", "trap 'echo trapped' RTMIN; kill -RTMIN $$; echo after", "trapped\nafter\n"],
    [
      "command_not_found_handle",
      "command_not_found_handle() { exit 43; }; missing; echo $?",
      "43\n",
    ],
  ];
  for (const [name, script, output] of cases)
    await t.test(name, async () => assert.equal(await guest.text(["bash", "-c", script]), output));

  await t.test("printf %a", async () =>
    assert.match(await guest.text(["bash", "-c", "printf %a 1.5"]), /^0x.*p/),
  );
});

test("bash runs scripts", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, bash(), options);

  // Each of these starts its child another way.
  const cases: [name: string, script: string, output: string][] = [
    ["a command", "/bin/echo hello", "hello\n"],
    ["a command that fails", "/bin/false; echo $?", "1\n"],
    ["a missing command", "missing 2>/dev/null; echo $?", "127\n"],
    ["a substitution", "x=1; y=$(x=2; echo inner); echo $x $y", "1 inner\n"],
    ["nested substitutions", "echo $(printf %s $(printf %s $(printf deep)))", "deep\n"],
    [
      "a substitution after a command",
      '/bin/true "$(echo first)"; x=$(echo second); echo $x $?',
      "second 0\n",
    ],
    ["a subshell", "x=1; (x=2; echo $x); echo $x", "2\n1\n"],
    [
      "a deep recursion in a subshell",
      'f() { local n=$1; ((n == 0)) || f "$((n - 1))"; }; (f 300) && echo done',
      "done\n",
    ],
    ["a subshell that traps EXIT", "(trap 'echo trapped' EXIT; :); echo after", "trapped\nafter\n"],
    ["a subshell in the background", "x=1; (x=2; exit 3) & wait $!; echo $? $x", "3 1\n"],
    ["a builtin in the background", "x=1; x=2 & wait $!; echo $x", "1\n"],
    ["a pipeline", "printf 'b\\na\\n' | sort | while read -r x; do echo $x; done", "a\nb\n"],
    ["a pipeline's status", "set -o pipefail; false | true; echo $?", "1\n"],
    [
      "a pipeline's status from programs",
      "set -o pipefail; /bin/false | /bin/true; echo $?",
      "1\n",
    ],
    ["a pipeline in a substitution", "x=$(echo text | cat); echo $x", "text\n"],
    ["a pipeline's statuses", "/bin/false | /bin/true; echo $? ${PIPESTATUS[@]}", "0 1 0\n"],
    [
      "a pipeline from a function that exits",
      "f() { exit 37; }; set -o pipefail; f | cat; echo $? ${PIPESTATUS[@]}",
      "37 37 0\n",
    ],
    [
      "a pipeline's last command by itself",
      "f() { read -r x; return 42; }; shopt -s lastpipe; echo text | f; echo $?",
      "42\n",
    ],
    ["a loop in the background", "for i in 1 2; do echo $i; done & wait", "1\n2\n"],
    ["a here-document", "x=1; cat <<EOF\n$x\nEOF", "1\n"],
    ["a literal here-document", "echo $(cat <<'EOF'\n$x\nEOF\n)", "$x\n"],
    ["a here-string", "cat <<<text", "text\n"],
    ["a redirection alone", "</dev/null; echo $?", "0\n"],
    ["a process substitution", "cat <(echo one) <(echo two)", "one\ntwo\n"],
    ["diff of process substitutions", "diff <(echo same) <(echo same) && echo same", "same\n"],
    ["an output process substitution", "echo text > >(cat >written); wait; cat written", "text\n"],
    [
      "a process substitution with an inherited descriptor",
      "echo text >inherited; exec 9<inherited; echo $(cat <(cat /dev/fd/9))",
      "text\n",
    ],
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

  await t.test("talks to a coprocess with a name", async () => {
    const script = `
      coproc ECHO { for _ in 1 2; do read -r x || exit; echo "got $x"; done; }
      [[ $ECHO_PID == $! ]] && echo "same process"
      pid=$ECHO_PID
      exec {from}<&"\${ECHO[0]}" {to}>&"\${ECHO[1]}"
      for word in one two; do echo $word >&$to; read -r answer <&$from; echo $answer; done
      wait $pid; echo $?`;
    assert.equal(await guest.text(["bash", "-c", script]), "same process\ngot one\ngot two\n0\n");
  });

  // Bash finds these errors in the child, which must end with a status and not
  // die of a signal.
  const errors: [name: string, script: string, output: RegExp][] = [
    [
      "a pipeline that assigns to a constant",
      "exec 2>&1; readonly x=1; set -o pipefail; x=2 | cat; echo $? ${PIPESTATUS[@]}",
      /x: readonly variable\n1 1 0\n$/,
    ],
    [
      "a here-document that can't expand",
      "cat 2>&1 <<EOF\n${x?no value}\nEOF\necho $?",
      /no value\n1\n$/,
    ],
    ["a subshell whose input can't expand", '(:) 2>&1 <"${x?no value}"; echo $?', /no value\n1\n$/],
  ];
  for (const [name, script, output] of errors)
    await t.test(`reports ${name}`, async () =>
      assert.match(await guest.text(["bash", "-c", script]), output),
    );

  await t.test("runs a file that names no interpreter", async () => {
    await guest.fs.writeTextFile("/tmp/plain", "echo from $BASH_VERSION\n", { mode: 0o755 });
    assert.match(await guest.text(["bash", "-c", "x=$(./plain); echo $x $?"]), /^from 5.* 0\n$/);
  });

  await t.test("a trapped signal interrupts wait", { timeout: 10_000 }, async () => {
    await guest.sh("mkfifo ready");
    const script = `trap 'echo trapped' USR1
      read -r _ <ready & echo started
      wait $!; echo $?
      wait $!; echo $?`;
    const child = await guest.spawn(["bash", "-c", script], { cwd: "/tmp" });
    const screen = new Screen(child);
    await screen.expect(/started\n/);
    await guest.sh(`until grep -q '^State:.S' /proc/${child.pid}/status; do sleep 0.05; done`);
    await child.kill("SIGUSR1");
    await screen.expect(/^trapped\n138\n$/);
    await guest.sh("echo >ready");
    await screen.expect(/^0\n$/);
    await child.status;
  });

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
