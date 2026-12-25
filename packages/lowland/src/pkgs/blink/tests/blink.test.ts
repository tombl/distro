// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fetch, host, select, tree } from "../../../build/value.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { blink, lib } from "../../index.ts";

const ALPINE = "3.25.1";
const alpine = lib.unpack(
  fetch(
    `https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-${ALPINE}-x86_64.tar.gz`,
    "sha256-sTghQMjmwbg9Kqeh4vHqltBJEQ6edfeepkr2PsD6WlM=",
  ),
);

// A Rust program that starts commands from several threads.
const fd = lib.unpack(
  fetch(
    "https://github.com/sharkdp/fd/releases/download/v10.3.0/fd-v10.3.0-x86_64-unknown-linux-musl.tar.gz",
    "sha256-K2v6roxI8SBQgTwv/hiExh6ibnUNgD35yRFFUKMUzRQ=",
  ),
);

const python = lib.unpack(
  fetch(
    "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.14.11%2B20261215-x86_64-unknown-linux-musl-install_only_stripped.tar.gz",
    "sha256-nni6a1nl0T/JBV2WkIpsFWEeQU2J75UT3rxuXnFZ+PQ=",
  ),
);

test("Blink interprets x86-64 Linux programs", { timeout: 900_000 }, async (t) => {
  const { options } = await fixture(t);
  const root = tree({
    "/": alpine,
    "/usr/bin/blink": select(blink(), "/usr/bin/blink"),
    "/usr/bin/fd": select(fd, "/fd"),
    "/usr/lib/python": python,
    "/usr/lib/check.py": host(new URL("check.py", import.meta.url)),
  });
  const guest = await boot(t, root, options);
  const x86 = (...argv: string[]) => guest.text(["/usr/bin/blink", ...argv]);

  await t.test("Alpine's BusyBox and apk use its musl loader", async () => {
    assert.equal(await x86("/bin/cat", "/etc/alpine-release"), `${ALPINE}\n`);
    assert.equal(await x86("/bin/uname", "-m"), "x86_64\n");
    assert.equal(await x86("/sbin/apk", "info", "-e", "musl"), "musl\n");
  });

  await t.test("a program with threads starts others", async () => {
    const found = await x86(
      "/usr/bin/fd",
      "--threads=3",
      ".",
      "/etc/apk/keys",
      "-x",
      "echo",
      "{/}",
    );
    const keys = await x86("/bin/ls", "/etc/apk/keys");
    assert.deepEqual(found.split("\n").sort(), keys.split("\n").sort());
  });

  // On other Linux systems the mappings are all "ok", and the private one is b'x' again.
  await t.test("Python forks beside a thread, and memory isn't shared by mistake", async () => {
    assert.equal(
      await x86("/usr/lib/python/bin/python3", "-W", "ignore", "/usr/lib/check.py"),
      [
        "fork 7 b'child' b'parent'",
        "fork 7 b'child' b'parent'",
        "run b'from python\\n'",
        "dontneed b'x\\x00' b'\\x00x' 8192",
        "1, No such device, No such device, No such device",
        "3, No such device, No such device, No such device",
        "2, ok, ok, ok",
        "private Invalid argument",
        "msync None",
        "",
      ].join("\n"),
    );
  });
});
