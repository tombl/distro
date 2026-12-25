// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { busybox, bzip2, lib, libarchive, openssl, xz, zlib, zstd } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libarchive passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libarchive-check",
      buildDeps: [zlib(), bzip2().dev, xz().dev, zstd().dev, openssl().dev],
      maxMemory: 1024 ** 3,
      // The tests give up root for the user nobody. Two are left out, as a
      // sparse file takes its full size in the build machine's memory; they pass
      // on a disk. BusyBox's lzop can't compress as well as a test asks.
      build: `
        echo "root:x:0:0:root:/root:/bin/sh" >/etc/passwd
        echo "nobody:x:65534:65534:nobody:/:/bin/false" >>/etc/passwd
        echo "root:x:0:" >/etc/group
        echo "nobody:x:65534:" >>/etc/group
        rm -f "$(command -v lzop)"
        ./configure --disable-shared --without-xml2 --without-expat
        make libarchive/test/list.h
        sed -i '/(test_sparse_basic)/d; /(test_fully_sparse_files)/d' libarchive/test/list.h
        make -j"$CORES" check >"$out/log" 2>&1 || { cat test-suite.log; exit 1; }
        cat *_test.log >>"$out/log"
      `,
    },
    options,
  );
  assert.match(log, /^# PASS: +5$/m);
  assert.match(log, /^# FAIL: +0$/m);
  const ran = [...log.matchAll(/^ +Tests run: +(\d+)$/gm)].map(([, count]) => Number(count));
  assert.deepEqual(
    ran.toSorted((a, b) => a - b),
    [18, 35, 50, 81, 1011],
  );
});

test("bsdtar makes archives that other programs read, and reads theirs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), libarchive()), options);
  await guest.sh(`
    mkdir -p in/deep
    seq 100000 >in/numbers
    echo Größe >in/deep/größe
    ln -s numbers in/link
  `);
  // Level 9 takes more memory than a program usually has.
  await guest.sh(`
    bsdtar -cJf in.tar.xz --options xz:compression-level=9 in
    bsdtar -cf in.zip --format zip in
    bsdtar -cf in.iso --format iso9660 in
    bsdtar --zstd -cf in.tar.zst in
  `);
  for (const extract of [
    "tar -xJf ../in.tar.xz",
    "unzip -q ../in.zip in/numbers in/deep/größe && ln -s numbers in/link",
    "bsdtar -xf ../in.iso",
    "bsdtar -xf ../in.tar.zst",
    "tar -C .. -czf - in | bsdtar -xf -",
  ])
    await guest.sh(`rm -rf out; mkdir out; cd out; ${extract}; diff -r in ../in; readlink in/link`);
});
