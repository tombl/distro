// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { make } from "../../index.ts";

const MAKEFILE = `
all: out
out: mid
	cat mid > out
	echo done >> out
mid: in
	cat in > mid
	echo mid-built >> mid
in:
	echo in-built > in

world: $(shell echo w1 w2)
w1:
	echo one > w1
w2:
	echo two > w2

fails:
	echo before
	false
	echo after > should-not-exist

.PHONY: all world clean
clean:
	rm -f in mid out w1 w2
`;

test("make runs recipes with the shell it depends on", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, make(), options);
  assert.match(await guest.text(["make", "--version"]), /^GNU Make 4\.4\.1\n/);
  await guest.fs.writeTextFile("/tmp/Makefile", MAKEFILE);

  await t.test("targets build after what they depend on", async () => {
    await guest.sh("make");
    assert.equal(await guest.sh("cat out"), "in-built\nmid-built\ndone\n");
  });

  await t.test("a second run has nothing to do", async () => {
    assert.match(await guest.text(["make"]), /Nothing to be done|up to date/);
  });

  await t.test("$(shell) names targets, which build in parallel", async () => {
    await guest.sh("make clean; make -j2 world");
    assert.equal(await guest.sh("cat w1 w2"), "one\ntwo\n");
  });

  await t.test("a failing command stops its target", async () => {
    const { status, stdout, stderr } = await guest.run(["make", "fails"], { cwd: "/tmp" });
    assert.equal(status.code, 2);
    assert.match(new TextDecoder().decode(stdout), /before/);
    assert.match(new TextDecoder().decode(stderr), /\[Makefile:\d+: fails\] Error 1/);
    await assert.rejects(guest.fs.stat("/tmp/should-not-exist"), { code: "ENOENT" });
  });
});

// This make does little but start commands, so most keys arrive while one is
// starting. A command that stopped just then used to hang make and the shell.
test("Ctrl-Z works while make starts a command", { timeout: 60_000 }, async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, make(), options, { cpus: 2 });
  const targets = Array.from({ length: 5000 }, (_, i) => `t${i}`).join(" ");
  await guest.fs.writeTextFile(
    "/tmp/Makefile",
    `all: ${targets}\n${targets}:\n\t@/bin/busybox echo run\n`,
  );
  const shell = await guest.spawn(["sh", "-i"], {
    cwd: "/tmp",
    env: { TERM: "xterm", PS1: "ready> " },
    terminal: true,
  });
  const screen = new Screen(shell);
  await screen.expect(/ready> /);
  await screen.type("make\n");
  for (let i = 0; i < 100; i++) {
    // Output from the job shows that the key reaches it, and not the shell.
    await screen.expect(/^run\r\n/m);
    await setTimeout(i % 5);
    await screen.type("\x1a");
    await screen.expect(/Stopped[^]*ready> /);
    await screen.type("fg\n");
    await screen.expect(/^make\r\n/m);
  }
  await screen.expect(/^run\r\n/m);
  await screen.type("\x03");
  await screen.expect(/ready> /);
  await screen.type("exit\n");
  await shell.status;
});
