// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { build } from "../../../build/index.ts";
import { lib, libcap } from "../../index.ts";
import { FLAGS, patches } from "../recipe.ts";
import pin from "../source.json" with { type: "json" };

test("libcap's commands give out and take away capabilities", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, libcap(), options);

  await t.test("setcap lets a file do what only root may", async () => {
    // Only root may read another user's file, or a program with the capability.
    const script = `cp /usr/bin/busybox cat
echo secret >secret
chmod 600 secret
! capsh --user=nobody -- -c './cat secret'
setcap cap_dac_read_search=ep cat
getcap cat
capsh --user=nobody -- -c './cat secret'
setcap -r cat
! capsh --user=nobody -- -c './cat secret'`;
    await guest.sh(`mkdir -p /etc
echo 'nobody:x:65534:65534:nobody:/:/bin/sh' >>/etc/passwd
echo 'nobody:x:65534:' >>/etc/group`);
    assert.equal(await guest.sh(script), "cat cap_dac_read_search=ep\nsecret\n");
  });

  await t.test("capsh starts programs without some of them", async () => {
    // "-+" runs the shell in a child, where "--" replaces capsh by it.
    for (const how of ["--", "-+"])
      assert.match(
        await guest.sh(`capsh --drop=cap_chown ${how} -c '! chown 1 /tmp 2>&1; getpcaps $$ 2>&1'`),
        /not permitted[^]*cap_chown-ep/,
      );
    await guest.sh("capsh --forkfor=60 --killit=9");
  });
});

test("cap_launch() passes libcap's own test", async (t) => {
  const { options } = await fixture(t);
  const check = lib.pkg(() => ({
    name: "libcap-check",
    version: pin.version,
    src: lib.source(pin, { patches }),
    build: `
      cp progs/capshdoc.c progs/capshdoc.c.cf
      make ${FLAGS} SUDO= -C tests run_libcap_launch_test >"$out/log"
    `,
  }));
  const log = await (await (await build(check(), options)).read("/log")).text();
  assert.match(log, /^cap_launch_test: PASSED$/m);
});
