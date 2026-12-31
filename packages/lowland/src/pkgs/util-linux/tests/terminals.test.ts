// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import type { System } from "../../../../test/pkgs/guest.ts";
import { has_signals, kill, process_status, read, run, settled, start, until } from "./helpers.ts";

const stopped = (guest: System, pid: number) =>
  until(`process ${pid} to stop`, async () => (await process_status(guest, pid))?.state === "T");

const gone = (guest: System, pid: number) =>
  until(`process ${pid} to be gone`, async () => !(await process_status(guest, pid)));

test("script runs a command on a terminal of its own", async (t) => {
  const guest = await start(t);
  const typescript = () => read(guest, "/tmp/typescript");

  await t.test("script records it, and scriptreplay shows it again", async () => {
    const command = "tty && test -t 0 && test -t 1 && test -t 2 && echo recorded";
    const recorded = await run(guest, [
      "script",
      "-q",
      "-c",
      command,
      "-T",
      "timing",
      "typescript",
    ]);
    assert.equal(recorded.status, 0, recorded.err);
    assert.match(recorded.out, /recorded/);
    assert.match(await typescript(), /\/dev\/pts\/\d+\r\nrecorded/);
    const replayed = await run(guest, ["scriptreplay", "-T", "timing", "-O", "typescript"]);
    assert.equal(replayed.status, 0, replayed.err);
    assert.match(replayed.out, /recorded/);
  });

  await t.test("scriptlive types recorded input again", { timeout: 10_000 }, async () => {
    const input = "test -t 0 && test -t 1 && test -t 2 && tty >ran\nexit\n";
    const record = ["script", "-q", "-e", "-I", "input", "-O", "output", "-T", "live-timing"];
    const recorded = await run(guest, [...record, "-c", "sh"], { input });
    assert.equal(recorded.status, 0, recorded.err);
    assert.notEqual(await read(guest, "/tmp/input"), "");
    assert.notEqual(await read(guest, "/tmp/live-timing"), "");

    await guest.fs.remove("/tmp/ran");
    const live = "scriptlive -d 100 -c sh -I input -T live-timing";
    const outer = ["script", "-q", "-e", "-c", `tty >outer; exec ${live}`, "typescript"];
    const replayed = await run(guest, outer);
    assert.equal(replayed.status, 0, replayed.err);
    assert.match(await typescript(), />>> scriptlive: done\./);
    const terminal = await read(guest, "/tmp/ran");
    assert.match(terminal, /^\/dev\/pts\/\d+\n$/);
    assert.notEqual(terminal, await read(guest, "/tmp/outer"));
  });

  await t.test("script blocks signals it doesn't handle", { timeout: 10_000 }, async () => {
    const child = await guest.spawn(
      ["script", "-q", "-c", 'echo "parent $PPID"; read -r _; echo released', "typescript"],
      { cwd: "/tmp" },
    );
    const screen = new Screen(child);
    const [, parent] = await screen.expect(/parent (\d+)\r\n/);
    const status = await process_status(guest, Number(parent));
    assert.ok(status && has_signals(status.blocked, "USR2"), `blocked: ${status?.blocked}`);
    await screen.type("\n");
    assert.equal((await child.status).code, 0);
    assert.match(await typescript(), /released/);
  });

  await t.test("its command gets the signals script was started with", async () => {
    await guest.sh(`trap '' USR1
      script -q -c 'kill -USR1 $$; grep SigBlk /proc/self/status' typescript`);
    assert.match(await typescript(), /^SigBlk:\t0{16}\r$/m);
  });

  await t.test("it stops and continues with its command", { timeout: 10_000 }, async () => {
    const child = await guest.spawn(
      ["script", "-q", "-c", "kill -STOP $$; echo continued", "typescript"],
      { cwd: "/tmp" },
    );
    // When its command stops, script stops itself, and it continues both.
    await stopped(guest, child.pid);
    await kill(guest, "CONT", child.pid);
    assert.equal((await child.status).code, 0);
    assert.match(await typescript(), /continued/);
  });

  await t.test("setsid --ctty gives its command the terminal", async () => {
    const show =
      'test -t 0 && read -r pid _ _ _ _ session _ </proc/self/stat; echo "$pid $session"';
    const setsid = `setsid --fork --wait --ctty sh -c '${show}'`;
    const { out, err, status } = await run(guest, [
      "script",
      "-q",
      "-e",
      "-c",
      setsid,
      "typescript",
    ]);
    assert.equal(status, 0, err);
    const [, pid, session] = /^(\d+) (\d+)\r\n$/.exec(out) ?? assert.fail(out);
    assert.equal(session, pid);
  });
});

// A pager has to leave the terminal as it found it.
const RESTORES = `before=$(stty -g) && "$@"
code=$?
[ "$(stty -g)" = "$before" ] && echo restored
exit $code`;

/** Starts a program on a terminal, and returns once it shows something. */
async function show(
  guest: System,
  argv: string[],
  shows: RegExp,
  env: Record<string, string> = {},
) {
  const child = await guest.spawn(["sh", "-c", RESTORES, "sh", ...argv], {
    cwd: "/tmp",
    env: { TERM: "xterm", ...env },
    terminal: true,
  });
  const screen = new Screen(child);
  await screen.expect(shows);
  const pid = Number(await guest.text(["pidof", argv[0]!]));
  return {
    screen,
    pid,
    async ended() {
      assert.equal((await child.status).code, 0, screen.output);
      await screen.ended;
      assert.match(screen.output, /restored\r\n$/);
    },
  };
}

test("irqtop and more give the terminal back", async (t) => {
  const guest = await start(t);

  await t.test("irqtop ends when asked to", { timeout: 5_000 }, async () => {
    const { screen, ended } = await show(guest, ["irqtop", "-d", "10"], /irqtop/);
    await screen.type("q");
    await ended();
  });

  await guest.sh("seq 200 >numbers");
  const more = (env?: Record<string, string>) => show(guest, ["more", "numbers"], /--More--/, env);

  await t.test("more runs commands and an editor", { timeout: 10_000 }, async () => {
    // A shell clears its mask once it has started a program, so this reads
    // the mask by itself.
    const shell = `#!/bin/sh
      while read -r key value; do [ "$key" = SigBlk: ] && mask=$value; done </proc/self/status
      echo "$$ $mask $*" >/tmp/shell-ran\n`;
    await guest.fs.writeTextFile("/tmp/shell", shell, { mode: 0o755 });
    const editor = '#!/bin/sh\necho "$$ $*" >/tmp/editor-ran\n';
    await guest.fs.writeTextFile("/tmp/editor", editor, { mode: 0o755 });

    const { screen, ended } = await more({ SHELL: "/tmp/shell", VISUAL: "/tmp/editor" });
    await screen.type("!");
    await screen.expect(/!/);
    await screen.type("some command\n");
    const ran = await until("the shell", () => read(guest, "/tmp/shell-ran"));
    const [, shell_pid, mask, args] = /^(\d+) (\w+) (.*)\n$/.exec(ran) ?? assert.fail(ran);
    assert.equal(args, "-c some command");
    assert.ok(has_signals(mask!, "INT", "QUIT", "TSTP", "CONT", "WINCH"), `blocked: ${mask}`);
    await gone(guest, Number(shell_pid));

    await screen.type("v");
    const edited = await until("the editor", () => read(guest, "/tmp/editor-ran"));
    const [, editor_pid] = /^(\d+) .*numbers\n$/.exec(edited) ?? assert.fail(edited);
    await gone(guest, Number(editor_pid));

    await screen.type("q");
    await ended();
  });

  await t.test("more stops, continues and ends on signals", { timeout: 10_000 }, async () => {
    const { screen, pid, ended } = await more();
    await kill(guest, "QUIT", pid);
    await screen.expect(/Use q or Q to quit/);
    await kill(guest, "WINCH", pid);
    // SIGCONT takes back a SIGTSTP that hasn't been seen.
    await guest.sh(`for i in $(seq 20); do kill -TSTP ${pid}; kill -CONT ${pid}; done`);
    await settled(guest, pid);
    await kill(guest, "TSTP", pid);
    await stopped(guest, pid);
    await kill(guest, "CONT", pid);
    await settled(guest, pid);
    await screen.type("q");
    await ended();
  });

  await t.test("more ends on SIGINT", { timeout: 10_000 }, async () => {
    const { pid, ended } = await more();
    await kill(guest, "INT", pid);
    await ended();
  });
});
