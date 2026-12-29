// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, file as text_file, tree } from "../../../build/index.ts";
import {
  apkTools,
  busybox,
  coreutils,
  file,
  filesystem,
  lib,
  lua,
  ncurses,
  patch,
  utilLinux,
} from "../../index.ts";

// Its post-install script records that it ran, and in which root.
const scripted = () =>
  exec({
    label: "apk scripted",
    root: tree({
      "/": lib.install(busybox(), apkTools()),
      "/files/scripted/payload": text_file(""),
    }),
    env: lib.BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      `
      printf '#!/bin/sh\\nls -d /only-in-* > /script-ran\\n' > /tmp/post-install
      apk mkpkg --files /files --info name:scripted --info version:1-r0 --info arch:wasm32 \
        --script post-install:/tmp/post-install --output /out
    `,
    ],
  });

test("apk installs, replaces and removes packages", async (t) => {
  const { options } = await fixture(t);
  const repository = lib.apk.repository([busybox(), filesystem(), lua(), ncurses(), patch()], {
    files: { "scripted-1-r0.apk": scripted() },
  });
  const root = tree({ "/": lib.install(busybox(), apkTools()), "/repo": repository });
  const guest = await boot(t, root, options);
  const add = "apk --allow-untrusted --repository /repo/wasm32/Packages.adb";
  const found = await guest.sh(`${add} search --verbose lua`);
  assert.match(found, /^lua-5\.4\.\d-r0 - Small scripting language, made to be embedded$/m);

  await t.test("reports its version and help", async () => {
    assert.match(await guest.text(["apk", "--version"]), /^apk-tools 3\.0\.5, compiled for wasm32/);
    // The build generates this text from the manual pages with Lua.
    const { stdout, stderr } = await guest.run(["apk", "add", "--help"]);
    assert.match(new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr), /apk add/);
  });

  await t.test("a package's script runs in the root it is installed in", async () => {
    await guest.sh(`
      mkdir -p /only-in-host /tmp/root/only-in-root
      ${add} --root /tmp/root --initdb add busybox scripted
      ${add} --initdb add busybox scripted
    `);
    assert.equal(await guest.fs.readTextFile("/tmp/root/script-ran"), "/only-in-root\n");
    assert.equal(await guest.fs.readTextFile("/script-ran"), "/only-in-host\n");
    await guest.sh("test -f /scripted/payload; test -f /tmp/root/scripted/payload");
  });

  await t.test("installed programs run, and are listed", async () => {
    await guest.sh(`${add} add lua patch`);
    assert.match(await guest.text(["lua", "-v"]), /^Lua 5\.4/);
    assert.match(await guest.text(["patch", "--version"]), /^GNU patch/);
    const names = await guest.sh("apk query --installed --fields name lua patch busybox");
    assert.deepEqual(names.match(/(?<=Name: ).+/g)?.sort(), ["busybox", "lua", "patch"]);
    assert.match(await guest.sh("apk info --who-owns /usr/bin/patch"), /owned by patch-/);
    assert.match(await guest.sh("apk info --who-owns /usr/bin/sh"), /owned by busybox-/);
  });

  // apk keeps no copy of a file that another package replaced.
  await t.test("reinstalling a package restores the files another replaced", async () => {
    await guest.sh(`
      apk del patch
      test ! -e /usr/bin/patch
      ${add} fix busybox
    `);
    assert.match(await guest.sh("apk info --who-owns /usr/bin/patch"), /owned by busybox-/);
    assert.match(await guest.sh("patch --help 2>&1"), /BusyBox/);
  });
});

test("a command that three packages have changes hands as they come and go", async (t) => {
  const { options } = await fixture(t);
  const providers = [busybox(), coreutils(), utilLinux()];
  const root = tree({
    "/": lib.install(busybox(), apkTools()),
    "/repo": lib.apk.repository([...providers, filesystem(), file(), ncurses()]),
  });
  const guest = await boot(t, root, options);
  const add = "apk --allow-untrusted --repository /repo/wasm32/Packages.adb";
  const owner = () => guest.sh("apk info --who-owns /usr/bin/kill");
  await guest.sh(`${add} --initdb add busybox coreutils util-linux`);
  assert.match(await guest.text(["/usr/bin/kill", "--version"]), /util-linux/);
  assert.match(await owner(), /owned by util-linux-/);

  // apk keeps no copy of a file that another package replaced.
  await guest.sh("apk del util-linux; test ! -e /usr/bin/kill; busybox kill -l");
  await guest.sh(`${add} fix coreutils`);
  assert.match(await guest.text(["/usr/bin/kill", "--version"]), /GNU coreutils/);
  assert.match(await owner(), /owned by coreutils-/);
  assert.match(await guest.sh("apk info --who-owns /usr/bin/sh"), /owned by busybox-/);
});

test("apk verifies a repository's signature and downloads from it", async (t) => {
  const { options } = await fixture(t);
  const root = tree({
    "/": lib.install(busybox(), apkTools()),
    "/repo": lib.apk.repository([patch()]),
  });
  const guest = await boot(t, root, options);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  await guest.sh("mkdir trusted; ip link set lo up; cp -r /repo www");
  await guest.fs.writeTextFile("/tmp/site.key", privateKey);
  await guest.fs.writeTextFile("/tmp/trusted/site.rsa.pub", publicKey);
  await guest.sh(`
    apk --allow-untrusted --sign-key site.key adbsign www/wasm32/Packages.adb
    httpd -p 127.0.0.1:18080 -h /tmp/www
  `);
  const add = (keys: string) =>
    guest.run(
      [
        "apk",
        "--root",
        "/tmp/root",
        "--initdb",
        "--arch",
        "wasm32",
        "--keys-dir",
        keys,
        "--repository",
        "http://127.0.0.1:18080/wasm32/Packages.adb",
        "add",
        "patch",
      ],
      { cwd: "/tmp" },
    );

  await guest.sh("mkdir empty");
  const untrusted = await add("/tmp/empty");
  assert.notEqual(untrusted.status.code, 0);
  assert.match(new TextDecoder().decode(untrusted.stderr), /UNTRUSTED/);
  const trusted = await add("/tmp/trusted");
  assert.equal(trusted.status.code, 0, new TextDecoder().decode(trusted.stderr));
  assert.match(await guest.text(["/tmp/root/usr/bin/patch", "--version"]), /^GNU patch/);
});
