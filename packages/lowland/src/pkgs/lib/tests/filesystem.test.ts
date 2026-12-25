// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { blobStorage, memoryStorage } from "../../../../test/storage.ts";
import { type Artifact, build, exec, file, merge, symlink, tree } from "../../../build/index.ts";
import { blockDevice } from "../../../machine/index.ts";
import { e2fsprogs, erofsUtils, lib } from "../../index.ts";

const contents = tree({
  "/tree/directory": exec({
    root: lib.seed,
    env: lib.BUILD_ENV,
    argv: ["sh", "-ec", "mkdir -m 1777 -p /out/sticky && chmod 750 /out"],
  }),
  "/tree/empty": tree({}),
  "/tree/link": symlink("program/../missing"),
  "/tree/name with a space": file(""),
  "/tree/private": file("x".repeat(10_000), { mode: 0o600 }),
  "/tree/program": file("#!/bin/sh\n", { mode: 0o4755 }),
});

const size = 4 * 1024 ** 2;

const LIST = `
cd "$1"
find . | sort | while read -r path; do stat -c "%n %a %u:%g %Y" "$path"; done
readlink link
wc -c < private`;

test("the kernel mounts EROFS and ext4 images of a tree, and cpio unpacks its archive", async (t) => {
  const { options } = await fixture(t);
  const archive = await build(lib.cpio(contents), options);
  const image = await build(lib.erofs(contents), options);
  const disk = await build(lib.ext4(contents, { size }), options);
  assert.equal((await disk.read()).size, size);

  const guest = await boot(t, lib.seed, options, {
    devices: [
      blockDevice(blobStorage(await image.read())),
      blockDevice(
        memoryStorage(new Uint8Array(await (await disk.read()).arrayBuffer()), { writable: true }),
      ),
    ],
  });
  await guest.fs.writeFile("/tmp/archive", await (await archive.read()).bytes());
  await guest.sh(`
    mkdir /tmp/cpio /tmp/erofs /tmp/ext4
    mount -t erofs -o ro /dev/vdb /tmp/erofs
    mount -t ext4 /dev/vdc /tmp/ext4
    cd /tmp/cpio && cpio -i -m < /tmp/archive`);
  // 1980: every time zone's.
  const date = lib.BUILD_ENV.SOURCE_DATE_EPOCH;
  for (const name of ["cpio", "erofs", "ext4"]) {
    const listing = await guest.text(["sh", "-ec", LIST, "sh", `/tmp/${name}/tree`]);
    assert.deepEqual(
      listing.trimEnd().split("\n"),
      [
        `. 755 0:0 ${date}`,
        `./directory 750 0:0 ${date}`,
        `./directory/sticky 1777 0:0 ${date}`,
        `./empty 755 0:0 ${date}`,
        `./link 777 0:0 ${date}`,
        `./name with a space 644 0:0 ${date}`,
        `./private 600 0:0 ${date}`,
        `./program 4755 0:0 ${date}`,
        "program/../missing",
        "10000",
      ],
      name,
    );
  }

  // Packed again by a different root, the bytes are the same.
  const root = merge(lib.seed, erofsUtils().output, e2fsprogs().output);
  const again = await Promise.all(
    [
      (root?: Artifact) => lib.cpio(contents, { root }),
      (root?: Artifact) => lib.erofs(contents, { root }),
      (root?: Artifact) => lib.ext4(contents, { size, root }),
    ].map((pack) => Promise.all([build(pack(), options), build(pack(root), options)])),
  );
  for (const [usual, other] of again) assert.equal(other.hash, usual.hash);
});

test("an ext4 image needs a size in whole blocks", () => {
  for (const size of [0, 1000, NaN])
    assert.throws(() => lib.ext4(contents, { size }), /^TypeError: an ext4 image's size/);
});
