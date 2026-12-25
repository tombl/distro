// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, pv } from "../../index.ts";

test("pv shows the progress of data it copies unchanged", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), pv()), options);
  assert.match(await guest.text(["pv", "--version"]), /^pv 1\.12\.7/);
  await guest.sh("head -c 3000000 /dev/urandom >data; pv -q data | cmp - data");
  // Percentages, one to a line.
  const percent = await guest.sh("cat data | pv -n -s 3000000 2>&1 >/dev/null");
  assert.match(percent, /(^|\n)100\n$/);

  await t.test("draws a bar on a terminal, at a limited rate", async () => {
    const child = await guest.spawn(["sh", "-c", "pv -L 1500000 -i 0.2 /tmp/data | wc -c"], {
      env: { TERM: "xterm" },
      terminal: { rows: 24, columns: 80 },
    });
    const screen = new Screen(child);
    await screen.expect(/\[=+> +\] +\d{2}%/);
    await screen.expect(/\[=+>\] 100%/);
    await screen.expect(/3000000/);
    assert.equal((await child.status).code, 0);
    await screen.ended;
  });

  await t.test("says that it can't monitor a command", async () => {
    const { status, stderr } = await guest.run(["pv", "-M", "in", "--", "true"]);
    assert.notEqual(status.code, 0);
    assert.match(new TextDecoder().decode(stderr), /fork: Function not implemented/);
  });
});
