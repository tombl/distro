// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, fuse3, lib, pkgconf } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

// Upstream's examples: one shows a file that is only in the program, the other
// passes everything on to a directory.
const examples = lib.pkg(() => ({
  name: "fuse3-examples",
  version: pin.version,
  src: lib.source(pin),
  buildDeps: [fuse3().dev, pkgconf()],
  build: `
    mkdir -p "$out/usr/bin"
    for name in hello passthrough; do
      cc -Iinclude -o "$out/usr/bin/$name" "example/$name.c" \
        $(pkg-config --static --cflags --libs fuse3)
    done
  `,
}));

test("programs serve file systems with FUSE", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), fuse3(), examples()), options);
  assert.equal(await guest.text(["fusermount3", "--version"]), "fusermount3 version: 3.18.3\n");
  // Waits for the program that serves /mnt to end.
  const ended = (name: string) => `while pidof ${name} >/dev/null; do sleep .1; done`;
  await guest.sh("mkdir -p /mnt real; echo content >real/file");

  await t.test("in the background, until it is unmounted", async () => {
    assert.equal(
      await guest.sh(`hello --name=greeting /mnt
grep -c ' /mnt fuse.hello ' /proc/mounts
ls /mnt
cat /mnt/greeting
fusermount3 -u /mnt
${ended("hello")}
ls /mnt`),
      "1\ngreeting\nHello World!\n",
    );
  });

  await t.test("that can be written to, from several processes at once", async () => {
    await guest.sh(`passthrough -o modules=subdir,subdir=/tmp/real /mnt
test "$(cat /mnt/file)" = content
for i in 1 2 3 4 5 6 7 8; do
  { mkdir /mnt/$i; seq 20000 >/mnt/$i/numbers; mv /mnt/$i/numbers /mnt/$i/moved; } &
done
wait
seq 20000 >expected
for i in 1 2 3 4 5 6 7 8; do cmp expected /mnt/$i/moved; cmp expected real/$i/moved; done
rm -r /mnt/1
! [ -e real/1 ]
umount /mnt
${ended("passthrough")}`);
  });

  await t.test("in the foreground, and through mount", async () => {
    await guest.sh(`hello -f /mnt & pid=$!
until [ -e /mnt/hello ]; do kill -0 $pid; sleep .1; done
kill $pid; code=0; wait $pid || code=$?
# What fuse_main() returns after a signal.
test $code = 8
! [ -e /mnt/hello ]
mount.fuse3 hello /mnt
[ -e /mnt/hello ]
umount /mnt`);
  });

  await t.test("and unmounts what a killed program leaves behind", async () => {
    await guest.sh(`hello -o auto_unmount /mnt
[ -e /mnt/hello ]
kill -9 $(pidof hello)
while grep -q ' /mnt ' /proc/mounts; do sleep .1; done`);
  });
});
