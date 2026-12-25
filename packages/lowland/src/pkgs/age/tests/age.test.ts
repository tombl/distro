// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { age, busybox, lib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("age encrypts a file that only its recipient can read", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), age()), options, { cpus: 2 });
  assert.equal(await guest.text(["age", "--version"]), `v${pin.version}\n`);
  // Larger than the 64 KiB pieces it encrypts.
  await guest.sh(`
    seq 100000 > plain
    age-keygen -o key 2> /dev/null
    age-keygen -o other 2> /dev/null
    age-keygen -y key > recipient
    age -R recipient -o encrypted plain
    age -d -i key -o decrypted encrypted
    cmp plain decrypted
    ! grep -q 99999 encrypted
  `);
  const { status, stderr } = await guest.run(["age", "-d", "-i", "/tmp/other", "/tmp/encrypted"]);
  assert.equal(status.code, 1);
  assert.match(new TextDecoder().decode(stderr), /no identity matched/);

  await t.test("notices a changed file", async () => {
    await guest.sh("printf x | dd of=encrypted bs=1 seek=100000 conv=notrunc 2> /dev/null");
    const { status, stderr } = await guest.run(["age", "-d", "-i", "/tmp/key", "/tmp/encrypted"]);
    assert.equal(status.code, 1);
    assert.match(new TextDecoder().decode(stderr), /failed to decrypt and authenticate/);
  });
});
