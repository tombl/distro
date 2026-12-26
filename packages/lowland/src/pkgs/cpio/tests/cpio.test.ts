// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, merge, tree } from "../../../build/index.ts";
import { cpio, lib, tar } from "../../index.ts";

test("cpio stores and extracts files, here and on another host", async (t) => {
  const { options } = await fixture(t);
  const etc = tree({
    "/etc/hosts": file("127.0.0.1 localhost\n"),
    "/etc/passwd": file("root:x:0:0:root:/root:/bin/sh\n"),
  });
  const guest = await boot(t, merge(lib.install(cpio(), tar()), etc), options);
  assert.match(await guest.text(["cpio", "--version"]), /^cpio \(GNU cpio\) 2\.15\n/);
  await guest.sh(`mkdir -p src/dir out
echo hello >src/one.txt
echo world >src/dir/two.txt
ln src/one.txt src/link.txt
ln -s one.txt src/symlink
chmod 640 src/one.txt`);

  for (const format of ["newc", "crc", "odc", "ustar"])
    await t.test(format, async () => {
      await guest.sh(`rm -rf out/*
find src -depth | cpio --quiet -o -H ${format} >archive
cd out
cpio --quiet -id <../archive
diff -r ../src src
test "$(stat -c '%a %h' src/one.txt)" = "640 2"
test "$(readlink src/symlink)" = one.txt`);
    });

  await t.test("copies a tree", async () => {
    await guest.sh("rm -rf out/*; find src -depth | cpio --quiet -pdm out; diff -r src out/src");
  });

  await t.test("uses a remote shell", async () => {
    await guest.fs.writeTextFile(
      "/tmp/rsh",
      '#!/bin/sh\necho "$1 $2 $3" >>/tmp/rsh.out\nexec /usr/libexec/rmt\n',
      { mode: 0o755 },
    );
    await guest.sh(`rm -rf out/*
find src -depth | cpio --quiet -o --rsh-command=/tmp/rsh -F someone@localhost:/tmp/remote
cd out
cpio --quiet -id --rsh-command=/tmp/rsh -F someone@localhost:/tmp/remote
diff -r ../src src`);
    assert.equal(await guest.sh("cat rsh.out"), "localhost -l someone\n".repeat(2));
  });
});
