// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { blob_storage } from "../../../../test/storage.ts";
import { build, file, merge, tree } from "../../../build/index.ts";
import { blockDevice } from "../../../devices/index.ts";
import { apkTools, busybox, lib } from "../../index.ts";

const words = lib.pkg(() => ({
  name: "words",
  version: "1",
  description: "Some words",
  license: "MIT",
  output: tree({ "/usr/share/words": file("several words\n".repeat(20_000)) }),
}));
const reader = lib.pkg(({ version = "1" }) => ({
  name: "reader",
  version,
  description: "Read the words",
  license: "MIT",
  runtimeDeps: [busybox(), words()],
  output: tree({ "/usr/bin/reader": file(`#!/bin/sh\necho ${version}\n`, { mode: 0o755 }) }),
}));

test("an installed system can upgrade its packages and remove them", async (t) => {
  const { options } = await fixture(t);
  const system = lib.apk.install([busybox(), apkTools(), reader()]);
  const root = merge(
    system,
    tree({ "/repository": lib.apk.repository([reader({ version: "2" }), words()]) }),
  );
  const images = await Promise.all(
    (["deflate", "lzma"] as const).map((compression) =>
      build(lib.erofs(system, { compression }), options),
    ),
  );
  const files = await Promise.all(images.map((image) => image.read()));
  const guest = await boot(t, root, options, {
    devices: files.map((image) => blockDevice(blob_storage(image))),
  });

  await t.test("everything is in /usr, and the links that lead there are first", async () => {
    assert.equal(
      await guest.sh("for link in /bin /lib /sbin /usr/sbin; do readlink $link; done"),
      "usr/bin\nusr/lib\nusr/bin\nbin\n",
    );
    assert.match(await guest.sh("apk info --who-owns /bin"), /owned by filesystem-/);
  });

  await t.test("a compressed image has the same files", async () => {
    await guest.sh(`
      for disk in vdb vdc; do
        mkdir -p /tmp/image
        mount -t erofs -o ro /dev/$disk /tmp/image
        for path in /usr/share/words /bin/busybox /lib/apk/db/installed "$(command -v apk)"; do
          cmp "/tmp/image$path" "$path"
        done
        umount /tmp/image
      done
    `);
    const { size } = await (await build(lib.erofs(system), options)).read();
    for (const image of files) assert.ok(image.size < size / 2, `${image.size} of ${size} bytes`);
  });

  // Only what was asked for, by name alone: a version would prevent upgrades.
  assert.equal(await guest.fs.readTextFile("/etc/apk/world"), "apk-tools\nbusybox\nreader\n");
  assert.equal(await guest.sh("stat -c %a /tmp /root; ls /var/log"), "1777\n755\n");
  assert.equal(await guest.text(["reader"]), "1\n");

  const apk = "apk --allow-untrusted --repository /repository/wasm32/Packages.adb";
  await guest.sh(`${apk} upgrade`);
  assert.equal(await guest.text(["reader"]), "2\n");
  await guest.sh(`${apk} del reader`);
  await guest.sh("test ! -e /usr/share/words");
});
