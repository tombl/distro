// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, pinentry } from "../../index.ts";

test("pinentry asks for a passphrase on a terminal", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), pinentry()), options);
  for (const program of ["pinentry-tty", "pinentry-curses"])
    await t.test(program, async () => {
      const child = await guest.spawn(
        [
          "sh",
          "-c",
          `tty=$(tty)
printf 'SETDESC Unlock the key\\nSETPROMPT Secret:\\nGETPIN\\n' |
  ${program} --ttyname "$tty" >/tmp/answer; cat /tmp/answer`,
        ],
        { env: { TERM: "xterm" }, terminal: true },
      );
      const screen = new Screen(child);
      await screen.expect(/Unlock the key[^]*Secret:/);
      await screen.type("open sesame\r");
      await screen.expect(/D open sesame\r?\nOK/);
      await screen.ended;
      assert.equal(screen.output.match(/open sesame/g)?.length, 1);
    });
});
