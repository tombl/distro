// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { memory_storage } from "../../../../test/storage.ts";
import { blockDevice } from "../../../devices/index.ts";
import { busybox, erofsUtils, lib } from "../../index.ts";

const UUID = "01234567-89ab-cdef-0123-456789abcdef";

// The tree has the installed programs, a few megabytes of text, both kinds of
// link, an empty file, and files that nearly fill a block and are stored
// uncompressed, although their ends compress a little.
test("mkfs.erofs makes a root the kernel mounts and fsck.erofs accepts", async (t) => {
  const { options } = await fixture(t);
  const disk = memory_storage(new Uint8Array(32 * 1024 * 1024), { writable: true });
  const guest = await boot(t, lib.install(busybox(), erofsUtils()), options, {
    devices: [blockDevice(disk)],
  });
  await guest.sh(`
    mkdir -p tree/data/nested mnt
    cp -a /bin /sbin /usr tree/
    seq 1 500000 > tree/data/numbers
    echo hello > tree/data/nested/hello
    : > tree/data/empty
    ln -s nested/hello tree/data/link
    ln tree/data/numbers tree/data/numbers.hard
    for size in 4066 4080 4091; do
      awk -v size=$size 'BEGIN {
        srand(size)
        for (i = 64; i < size; i++) printf "%c", 1 + int(rand() * 255)
      }' > tree/data/tail.$size
      truncate -s $size tree/data/tail.$size
    done
  `);
  const mkfs = (image: string, ...args: string[]) =>
    guest.sh(`mkfs.erofs ${args.join(" ")} -L root --all-root -T0 -U ${UUID} -x-1 ${image} tree`);

  await t.test("the same tree makes the same image", async () => {
    await mkfs("root.img");
    await mkfs("again.img");
    await guest.sh("cmp root.img again.img; rm again.img");
  });

  await t.test("fsck.erofs and dump.erofs read it", async () => {
    await guest.sh("fsck.erofs root.img");
    assert.match(await guest.sh("dump.erofs root.img"), new RegExp(`Filesystem UUID:.*${UUID}`));
    await guest.sh("dump.erofs --path=/data/nested/hello root.img");
  });

  await t.test("the kernel mounts it with the same contents", async () => {
    await guest.sh(`
      dd if=root.img of=/dev/vdb bs=4096
      mount -t erofs -o ro /dev/vdb mnt
      diff -r tree mnt
    `);
    assert.equal(await guest.sh("readlink mnt/data/link"), "nested/hello\n");
    assert.equal(await guest.sh("stat -c %u:%g mnt/data/nested/hello"), "0:0\n");
    const inodes = await guest.sh("stat -c %i mnt/data/numbers mnt/data/numbers.hard");
    assert.equal(new Set(inodes.trim().split("\n")).size, 1);
    assert.equal(
      await guest.sh("chroot mnt /bin/busybox cat /data/nested/hello; umount mnt"),
      "hello\n",
    );
  });

  for (const algorithm of ["lzma", "deflate"])
    await t.test(`${algorithm} images extract to the same tree`, async () => {
      await mkfs("compressed.img", `-z${algorithm}`, "-C65536", "-Eztailpacking");
      await guest.sh(`
        [ "$(stat -c %s compressed.img)" -lt "$(stat -c %s root.img)" ]
        fsck.erofs --extract=extracted compressed.img
        diff -r tree extracted
        rm -r extracted compressed.img
      `);
    });
});
