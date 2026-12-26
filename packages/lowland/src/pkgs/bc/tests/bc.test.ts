// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { tree, union } from "../../../build/index.ts";
import { bc, busybox, lib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("bc and dc calculate", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), bc()), options);
  assert.match(await guest.sh("bc --version"), /^bc 1\.08\.2\n/);
  assert.match(await guest.sh("dc --version"), /^dc .*1\.5\.2/);
  assert.equal(
    await guest.sh("echo '2^100; scale=20; 1/7' | bc"),
    `${2n ** 100n}\n.${"142857".repeat(4).slice(0, 20)}\n`,
  );
  assert.equal(
    await guest.sh("echo 'scale=30; 4*a(1)' | bc -l"),
    "3.141592653589793238462643383276\n",
  );
  assert.equal(await guest.sh("dc -e '16o 255p 10o 2 200^ 7%p'"), "FF\n4\n");
  const { stderr } = await guest.run(["sh", "-c", "echo '1/0' | bc"]);
  assert.match(new TextDecoder().decode(stderr), /[Dd]ivide by zero/);

  await t.test("edits lines on a terminal", async () => {
    const child = await guest.spawn(["bc", "-q"], {
      env: { TERM: "xterm" },
      terminal: { rows: 24, columns: 80 },
    });
    const screen = new Screen(child);
    // Readline turns on bracketed paste when it starts to read a line. The
    // terminal would handle a key typed before that.
    const reading = /\x1b\[\?2004h/;
    await screen.expect(reading);
    await screen.type("6*70\n");
    await screen.expect(/\b420\r?\n/);
    // Up brings back the line, and Backspace changes it.
    await screen.expect(reading);
    await screen.type("\x1b[A\x7f1\n");
    await screen.expect(/\b426\r?\n/);
    await screen.expect(reading);
    await screen.type("quit\n");
    assert.equal((await child.status).code, 0);
    await screen.ended;
  });
});

test("bc passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const root = lib.install(busybox(), bc());
  const guest = await boot(t, union(root, tree({ "/bc": lib.source(pin) })), options);

  // Dittmer's cases, each of which prints something only if it's wrong.
  assert.equal(await guest.sh("cd /bc/Test; echo quit | bc signum"), "end of tests\n");
  // The rest only print. This is what they print on x86-64.
  const output = await guest.sh(`
    cd /bc/Test
    for file in *.b; do
      case $file in checklib.b | testfn.b) continue ;; esac
      echo $file
      bc -l $file </dev/null
    done | sha256sum
  `);
  assert.equal(output, "6f1a0b1bf340be6a2c730914c2cb769ea73e4263a7e1d268cb6abe9920dfd825  -\n");
});
