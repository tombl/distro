// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, unzip, zip } from "../../index.ts";

test("zip packs a directory that unzip restores", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), zip(), unzip()), options);
  assert.match(await guest.sh("zip -v"), /This is Zip 3\.0/);
  await guest.sh(`
    mkdir -p in/sub/dir
    seq 1 20000 >in/numbers
    cp /usr/bin/zip in/sub/dir/program
    chmod 750 in/sub/dir/program
    echo hi >in/sub/héllo.txt
    ln -s ../numbers in/sub/link
  `);

  // -T has unzip test the archive.
  for (const method of ["store", "deflate", "bzip2"])
    await t.test(`with ${method}`, async () => {
      await guest.sh("rm -rf out a.zip");
      await guest.text(["zip", "-qryT", "-Z", method, "a.zip", "in"]);
      await guest.text(["unzip", "-q", "a.zip", "-d", "out"]);
      await guest.text(["diff", "-r", "in", "out/in"]);
      assert.equal(await guest.fs.readLink("/tmp/out/in/sub/link"), "../numbers");
      assert.equal((await guest.fs.stat("/tmp/out/in/sub/dir/program")).mode & 0o777, 0o750);
      assert.equal(await guest.fs.readTextFile("/tmp/out/in/sub/héllo.txt"), "hi\n");
    });

  await t.test("changes an archive", async () => {
    await guest.sh("zip -qd a.zip in/numbers; echo new >in/new; zip -q a.zip in/new");
    const names = (await guest.text(["unzip", "-Z1", "a.zip"])).trim().split("\n");
    assert.ok(names.includes("in/new") && !names.includes("in/numbers"), names.join());
    assert.equal(await guest.text(["unzip", "-p", "a.zip", "in/new"]), "new\n");
  });

  await t.test("encrypts, and writes to a pipe", async () => {
    await guest.sh("zip -qP secret c.zip in/numbers; unzip -qP secret -p c.zip | cmp - in/numbers");
    const { status } = await guest.run(["unzip", "-qP", "wrong", "-t", "/tmp/c.zip"]);
    assert.notEqual(status.code, 0);
    // zip defaults to ZIP64 for streams. funzip reads only 32-bit sizes.
    await guest.sh("cat in/numbers | zip -q -fz- - - | funzip > restored");
    await guest.text(["cmp", "in/numbers", "restored"]);
  });
});
