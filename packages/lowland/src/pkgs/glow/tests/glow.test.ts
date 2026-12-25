// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, glow, lib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("glow shows Markdown", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), glow()), options, { cpus: 2 });
  assert.match(await guest.text(["glow", "--version"]), new RegExp(` version ${pin.version}\n`));

  await guest.fs.mkdir("/tmp/notes");
  await guest.fs.writeTextFile(
    "/tmp/notes/first.md",
    "# Trees\n\n- an *old* oak\n\n| kind | height |\n| --- | --- |\n| elm | 30 |\n",
  );
  const page = await guest.sh("glow -w 40 < notes/first.md");
  assert.match(page, /^ +# Trees +$/m);
  assert.match(page, /^ +• an \*old\* oak +$/m);
  assert.match(page, /^ +elm +\| 30 +$/m);

  await t.test("finds files and opens one on a terminal", async () => {
    const child = await guest.spawn(["glow", "notes"], {
      cwd: "/tmp",
      env: { TERM: "xterm-256color", HOME: "/tmp" },
      terminal: { rows: 24, columns: 80 },
    });
    const screen = new Screen(child);
    await screen.expect(/first\.md/);
    await screen.type("\r");
    await screen.expect(/an old oak/);
    await screen.type("q");
    assert.equal((await child.status).code, 0);
  });
});
