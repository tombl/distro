// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { blob_storage } from "../../../../test/storage.ts";
import { build, exec, merge } from "../../../build/index.ts";
import { blockDevice } from "../../../machine/index.ts";
import { busybox, erofsUtils, lib } from "../../index.ts";
import pin from "./lz4.json" with { type: "json" };

const lz4 = lib.pkg(() => ({
  name: "lz4",
  version: pin.version,
  src: lib.source(pin),
  build: `
    cd lib
    cc -O2 -c lz4.c lz4hc.c
    ar rcs liblz4.a lz4.o lz4hc.o
    install -Dm644 -t "$out/usr/lib" liblz4.a
    install -Dm644 -t "$out/usr/include" lz4.h lz4hc.h
  `,
}));

// In increasing order of physical cluster size: mounting an image grows the
// decompression buffers for good, so each is read before a bigger one is
// mounted. Clusters that decompress to several pages take LZ4 off its
// single-page path, and 256 KiB ones also span several pages of compressed
// data where pages are 64 KiB.
const IMAGES = {
  lz4: "-zlz4",
  "lz4hc-tailpacking": "-zlz4hc,12 -C65536 -Eztailpacking",
  deflate: "-zdeflate,level=9 -C65536 -Eztailpacking",
  lzma: "-zlzma -C65536",
  "lz4-pcluster": "-zlz4 -C262144",
};

// Long runs decompress to megabytes from one cluster, and incompressible data
// is stored as it is.
const images = exec({
  label: "compressed-images",
  root: merge(lib.seed, erofsUtils({ lz4: lz4() })),
  env: lib.BUILD_ENV,
  cwd: "/tmp",
  argv: [
    "sh",
    "-ec",
    `mkdir -p tree/nested /out
seq 1 500000 > tree/numbers
head -c 16777216 /dev/zero > tree/zeros
awk 'BEGIN { srand(1); for (i = 0; i < 262144; i++) printf "%c", 1 + int(rand() * 255) }' > tree/random
echo hello > tree/nested/hello
: > tree/empty
ln -s nested/hello tree/link
${Object.entries({ plain: "", ...IMAGES })
  .map(([name, args]) => `mkfs.erofs ${args} --all-root -T0 -Uclear -x-1 /out/${name}.img tree`)
  .join("\n")}`,
  ],
});

test("the kernel reads compressed images", async (t) => {
  const { options } = await fixture(t);
  const built = await build(images, options);
  const disk = async (name: string) => blockDevice(blob_storage(await built.read(`/${name}.img`)));
  // One decompression buffer for each CPU.
  const guest = await boot(t, busybox(), options, {
    cpus: 2,
    devices: await Promise.all(["plain", ...Object.keys(IMAGES)].map(disk)),
  });
  await guest.sh("mkdir plain image; mount -t erofs -o ro /dev/vdb plain");
  assert.equal(await guest.sh("cat plain/link"), "hello\n");

  for (const [index, name] of Object.keys(IMAGES).entries())
    await t.test(name, async () => {
      // Scattered reads first: they leave compressed data in the cache
      // instead of decompressing it in place, which is a different path.
      await guest.sh(`
        mount -t erofs -o ro /dev/vd${"cdefg"[index]} image
        for block in 7 300 1024 1900 2500 3700; do
          for file in numbers zeros; do
            dd if=plain/$file of=expected bs=4096 skip=$block count=1
            dd if=image/$file of=actual bs=4096 skip=$block count=1
            cmp expected actual
          done
        done
        diff -r plain image
        umount image
      `);
    });
});
