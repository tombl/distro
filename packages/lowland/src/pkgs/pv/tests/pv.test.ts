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

  await t.test("monitors what goes in and out of a command", async () => {
    const { status, stdout, stderr } = await guest.run(
      ["sh", "-c", "pv -M both -n -b -- wc -c </tmp/data"],
      { env: { TERM: "xterm" } },
    );
    assert.equal(status.code, 0);
    assert.equal(new TextDecoder().decode(stdout).trim(), "3000000");
    assert.match(new TextDecoder().decode(stderr), /(^|\n)[^\n]*\b3000000\n/);
  });

  await t.test("watches a process that it finds by name", async () => {
    const progress = await guest.sh(
      "sleep 2 </tmp/data & sleep 0.5; timeout 10 pv -n -i 0.2 -d =sleep 2>&1; wait",
    );
    assert.match(progress, /^ *0:data: 0$/m);
  });
});
