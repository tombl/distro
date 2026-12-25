// SPDX-License-Identifier: MIT
// A system installed before the workspace has directories where packages now have links to /usr.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { exec, file, tree } from "../../../packages/lowland/src/build/index.ts";
import {
  apkTools,
  busybox,
  caCertificates,
  coreutils,
  filesystem,
  lib,
} from "../../../packages/lowland/src/pkgs/index.ts";
import { fixture } from "../../../packages/lowland/test/pkgs/fixture.ts";
import { boot } from "../../../packages/lowland/test/pkgs/guest.ts";

// The library no longer makes packages with files outside /usr.
const old_package = (name: string, install: string) =>
  exec({
    label: `apk ${name}`,
    root: lib.install(busybox(), apkTools()),
    env: lib.BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      `
      mkdir -p /files/bin /files/sbin /files/lib /files/usr/bin /files/usr/sbin
      cd /files
      ${install}
      apk mkpkg --files /files --info name:${name} --info version:1.0-r0 --info arch:wasm32 \
        --output /out
    `,
    ],
  });

const old_repository = lib.apk.repository([], {
  files: {
    "busybox-1.0-r0.apk": old_package(
      "busybox",
      `
      cp /usr/bin/busybox bin
      for name in awk cp find ln mkdir readlink rm sed sh sync; do ln -s busybox bin/$name; done
      ln -s ../bin/busybox sbin/ifconfig
      ln -s ../../bin/busybox usr/bin/env
      ln -s ../../bin/busybox usr/sbin/chroot
    `,
    ),
    "apk-tools-1.0-r0.apk": old_package("apk-tools", "cp /usr/bin/apk bin; echo old > lib/old.a"),
  },
});

const repository = "/repo/wasm32/Packages.adb";

test("moves an old system into /usr, and upgrades it", { timeout: 120_000 }, async (t) => {
  const { options } = await fixture(t);
  const script = await readFile(new URL("../public/move.sh", import.meta.url), "utf8");
  const root = tree({
    "/": lib.install(busybox(), apkTools()),
    "/old-repo": old_repository,
    "/repo": lib.apk.repository([
      busybox(),
      filesystem(),
      apkTools(),
      caCertificates(),
      coreutils(),
    ]),
    "/move.sh": file(script.replace(/^REPOSITORY=.*$/m, `REPOSITORY=${repository}`)),
  });
  const guest = await boot(t, root, options);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  await guest.fs.writeTextFile("/tmp/site.key", privateKey);
  const apk = "apk --allow-untrusted --root /old";
  await guest.sh(`
    mkdir -p /old/tmp /old/dev /old/etc/apk
    ${apk} --initdb --repository /old-repo/wasm32/Packages.adb add busybox apk-tools
    test ! -L /old/bin
    echo mine > /old/bin/mine
    ln -s ../bin/busybox /old/usr/bin/mybox
    ln -s ../usr/bin/env /old/bin/env
    mkdir /old/lib.old
    echo kept > /old/lib.old/notes
    cp -r /repo /move.sh /old
    mknod -m 666 /old/dev/null c 1 3
  `);
  const move = async (path = "/move.sh") => {
    const { status, stdout, stderr } = await guest.run(["chroot", "/old", "sh", path]);
    const output = new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr);
    return { code: status.code, output };
  };

  await t.test("changes nothing without a trusted repository", async () => {
    assert.notEqual((await move()).code, 0);
    await guest.sh("test ! -L /old/bin; test ! -e /old/etc/apk/repositories");
  });

  await guest.sh(`apk --allow-untrusted --sign-key /tmp/site.key adbsign /old${repository}`);
  await guest.sh("mkdir -p /old/etc/apk/keys");
  await guest.fs.writeTextFile("/old/etc/apk/keys/site.rsa.pub", publicKey);

  await t.test("leaves it to the owner which of two files to keep", async () => {
    await guest.sh("echo other > /old/usr/bin/mine; echo own > /old/usr/bin/rm");
    const { code, output } = await move();
    assert.notEqual(code, 0);
    assert.match(output, /\/bin\/mine, because of \/usr\/bin\/mine/);
    assert.match(output, /\/usr\/bin\/rm, because of \/bin\/rm/);
    assert.doesNotMatch(output, /env|mybox|busybox/);
    await guest.sh("test ! -L /old/bin; rm /old/usr/bin/mine /old/usr/bin/rm");
  });

  for (const path of ["usr/bin", "usr/lib", "bin", "sbin", "lib", "usr/sbin"]) {
    await t.test(`still starts after an interruption at /${path}`, async () => {
      const swap = '"$tools/usr/bin/mv" --exchange -T "$work/$path" "/$path"';
      assert.ok(script.includes(swap));
      const stopping = script
        .replace(/^REPOSITORY=.*$/m, `REPOSITORY=${repository}`)
        .replace(swap, `${swap}; [ "$path" != ${path} ] || exit 9`);
      await guest.fs.writeTextFile("/old/stopping.sh", stopping);
      const { code, output } = await move("/stopping.sh");
      assert.equal(code, 9, output);
      await guest.sh("chroot /old /sbin/ifconfig -a; chroot /old /usr/bin/env apk info busybox");
    });
  }

  for (const run of ["first", "second"]) {
    await t.test(`the ${run} time`, async () => {
      const { code, output } = await move();
      assert.equal(code, 0, output);
      assert.doesNotMatch(output, /ERROR/);
      const links = await guest.sh("cd /old; for i in bin sbin lib usr/sbin; do readlink $i; done");
      assert.deepEqual(links.trim().split("\n"), ["usr/bin", "usr/bin", "usr/lib", "bin"]);
      assert.equal(await guest.fs.readTextFile("/old/usr/bin/mine"), "mine\n");
      assert.equal(await guest.fs.readTextFile("/old/lib.old/notes"), "kept\n");
      assert.match(await guest.sh(`${apk} info --who-owns /usr/bin/sh`), /owned by busybox-1\.38/);
      assert.match(await guest.sh(`${apk} info --who-owns /usr/bin/apk`), /owned by apk-tools-3/);
      // The new package has no such file, and the old one's went with it.
      await guest.sh(
        "test ! -e /old/usr/lib/old.a; test ! -e /old/.move-to-usr; chroot /old env true",
      );
      assert.equal(await guest.fs.readTextFile("/old/etc/apk/repositories"), `${repository}\n`);
    });
  }
});
