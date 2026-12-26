// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot, type System } from "../../../../test/pkgs/guest.ts";
import { tmux } from "../../index.ts";

const ENV = { TERM: "xterm-256color", LANG: "C.UTF-8", HOME: "/tmp", PS1: "$ " };
const SIZE = { rows: 30, columns: 100 };

async function machine(t: TestContext) {
  const { options } = await fixture(t);
  const guest = await boot(t, tmux(), options);
  const command = async (...argv: string[]) => (await guest.text(["tmux", ...argv])).trimEnd();
  /** Waits until a pane shows something. */
  const shows = async (pane: string, pattern: RegExp) => {
    let text = "";
    for (let i = 0; i < 200; i++) {
      text = await command("capture-pane", "-p", "-t", pane);
      if (pattern.test(text)) return text;
      await setTimeout(50);
    }
    assert.fail(`expected ${pattern} in ${JSON.stringify(text)}`);
  };
  return { guest, command, shows };
}

/** Runs `tmux` from a shell on a terminal, as a person would. */
async function terminal(guest: System) {
  const child = await guest.spawn(["sh"], { env: ENV, terminal: SIZE });
  const screen = new Screen(child);
  await screen.expect(/\$ $/);
  return { child, screen };
}

test("tmux splits a terminal, and its shells outlive it", async (t) => {
  const { guest, command, shows } = await machine(t);
  assert.equal(await command("-V"), "tmux 3.8a");
  const { child, screen } = await terminal(guest);

  await t.test("starts a server and a session", async () => {
    await screen.type("tmux new -s work\r");
    await screen.expect(/\[work\]/);
    await screen.type("echo $((40 + 2)) $(tty) $TERM\r");
    await screen.expect(/42 \/dev\/pts\/0 (tmux|screen)/);
  });

  await t.test("runs a shell in each pane", async () => {
    await screen.type('\x02"');
    await shows("work:0.1", /\$/);
    await screen.type("cd /usr; second=2; tty\r");
    await shows("work:0.1", /^\/dev\/pts\/1$/m);
    await screen.type("\x02%");
    await shows("work:0.2", /\$/);
    await screen.type("echo third-$second-; tty\r");
    await shows("work:0.2", /^third--\n\/dev\/pts\/2$/m);
    // Back to the second pane, whose shell has kept its state.
    await screen.type("\x02\x1b[D");
    await screen.type("echo second-$second-$PWD\r");
    await shows("work:0.1", /^second-2-\/usr$/m);
    assert.equal(
      await command("list-panes", "-F", "#{pane_width}x#{pane_height} #{pane_current_command}"),
      "100x14 sh\n50x14 sh\n49x14 sh",
    );
  });

  await t.test("keeps the shells running while nobody is attached", async () => {
    await screen.type("sleep 2; echo woke-$second\r");
    await screen.type("\x02d");
    await screen.expect(/\[detached \(from session work\)\]/);
    await screen.expect(/\$ $/);
    assert.equal(await command("list-clients"), "");
    await shows("work:0.1", /^woke-2$/m);
    await screen.type("tmux attach\r");
    await screen.expect(/woke-2/);
  });

  await t.test("follows the size of the terminal", async () => {
    await child.resize({ rows: 41, columns: 121 });
    // Two panes share a line, and tmux has the last row.
    for (let i = 0; i < 200; i++) {
      if ((await command("display", "-p", "#{window_width}x#{window_height}")) === "121x40") break;
      await setTimeout(50);
    }
    const size = await command("display", "-p", "-t", "work:0.1", "#{pane_height} #{pane_width}");
    await screen.type("stty size\r");
    await shows("work:0.1", new RegExp(`^${size}$`, "m"));
    assert.equal(await command("display", "-p", "#{window_width}x#{window_height}"), "121x40");
  });

  await t.test("closes a pane when its shell exits", async () => {
    await screen.type("exit\r");
    for (let i = 0; i < 200; i++) {
      if ((await command("list-panes")).split("\n").length === 2) return;
      await setTimeout(50);
    }
    assert.fail("the pane is still there");
  });

  await t.test("ends everything with the server", async () => {
    await screen.type("\x02:kill-server\r");
    await screen.expect(/\[server exited\]/);
    await screen.expect(/\$ $/);
    assert.equal(await guest.sh("pidof tmux || true"), "");
    await screen.type("tmux ls\r");
    await screen.expect(/no server running on \/tmp\/tmux-0\/default/);
    await screen.type("exit 0\r");
    assert.equal((await child.status).code, 0);
    await screen.ended;
    // The first shell was the test's, so none are left.
    assert.equal(await guest.sh("ps -o args | grep -c '^-sh' || true"), "0\n");
  });
});

test("tmux runs commands for jobs, pipes and popups", async (t) => {
  const { guest, command, shows } = await machine(t);
  await command("new-session", "-d", "-s", "jobs", "-x", "100", "-y", "30");

  await t.test("run-shell and if-shell", async () => {
    assert.equal(await command("run-shell", "echo out; echo $((6 * 7))"), "out\n42");
    assert.equal((await guest.run(["tmux", "run-shell", "exit 3"])).status.code, 3);
    assert.equal(await command("if-shell", "false", "display -p yes", "display -p no"), "no");
    await command("run-shell", "-b", "-c", "/usr", "pwd > /tmp/pwd");
    await guest.sh("until grep -qx /usr /tmp/pwd; do usleep 10000; done");
  });

  await t.test("a pane with a command of its own", async () => {
    await command("split-window", "-d", "-e", "NAME=value", "echo $NAME; exec sleep 1000");
    await shows("jobs:0.1", /^value$/m);
    // More than one argument starts no shell.
    await command("respawn-pane", "-k", "-t", "jobs:0.1", "sleep", "2000");
    assert.match(await guest.sh("ps -o args"), /^sleep 2000$/m);
    assert.doesNotMatch(await guest.sh("ps -o args"), /sleep 1000/);
    // The pane closes at once if its program doesn't exist.
    await command("split-window", "-d", "/missing", "argument");
    await setTimeout(500);
    assert.equal((await command("list-panes")).split("\n").length, 2);
  });

  await t.test("pipe-pane", async () => {
    await command("pipe-pane", "-t", "jobs:0.0", "tr a-z A-Z > /tmp/log");
    await command("send-keys", "-t", "jobs:0.0", "echo loud", "Enter");
    await shows("jobs:0.0", /^loud$/m);
    await command("pipe-pane", "-t", "jobs:0.0");
    await guest.sh("until grep -q '^LOUD' /tmp/log; do usleep 10000; done");
    // The other way: what the command writes is typed into the pane.
    await command("pipe-pane", "-I", "-t", "jobs:0.0", "echo 'echo typed-$((1 + 1))'");
    await shows("jobs:0.0", /^typed-2$/m);
  });

  await t.test("a popup, and a command in the status line", async () => {
    await command("set", "-g", "status-right", "#(echo status-$((2 + 3)))");
    const { child, screen } = await terminal(guest);
    await screen.type("tmux attach -t jobs\r");
    await screen.expect(/status-5/);
    await screen.type("\x02:display-popup -E 'tty; read -r x; echo $x > /tmp/popup'\r");
    await screen.expect(/\/dev\/pts\/\d+/);
    await screen.type("typed\r");
    await guest.sh("until grep -qx typed /tmp/popup; do usleep 10000; done");
    await screen.type("\x02d");
    await screen.expect(/\[detached \(from session jobs\)\]/);
    await child.close();
    await screen.ended;
  });

  await command("kill-server");
});
