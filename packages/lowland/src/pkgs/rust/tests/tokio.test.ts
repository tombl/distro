// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib } from "../../index.ts";
import { host } from "../../../build/index.ts";

const probe = lib.pkg(() => ({
  name: "tokio-probe",
  version: "0.1.0",
  ...lib.cargo(host(new URL("./tokio-probe/", import.meta.url))),
}));

test("tokio's net, fs, process and signal work, on several threads", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), probe()), options, { cpus: 4 });
  await guest.sh("ip link set lo up");
  for (const part of ["tcp", "udp", "unix", "files", "process"])
    await t.test(part, async () => {
      assert.equal(await guest.text(["tokio-probe", part]), "");
    });

  await t.test("signal", async () => {
    assert.equal(
      await guest.sh(`
        tokio-probe signal > signals &
        until grep -q ready signals; do sleep 0.1; done
        kill -HUP $!
        until grep -q hangup signals; do sleep 0.1; done
        kill -USR1 $!
        wait $!
        cat signals
      `),
      "ready\nhangup\nuser\n",
    );
  });

  await t.test("stdio", async () => {
    assert.equal(await guest.sh("printf 'a\\nb\\n' | tokio-probe stdio"), "a!\nb!\n");
  });
});
