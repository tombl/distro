// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fetch, host, select, tree, union } from "../../../build/value.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { blink, busybox, lib } from "../../index.ts";

const ALPINE = "3.25.1";
const alpine = lib.unpack(
  fetch(
    `https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-${ALPINE}-x86_64.tar.gz`,
    "sha256-sTghQMjmwbg9Kqeh4vHqltBJEQ6edfeepkr2PsD6WlM=",
  ),
);

// An executable or static-PIE x86-64 ELF file.
const MAGIC = "\\x7fELF\\x02\\x01\\x01" + "\\x00".repeat(9) + "\\x02\\x00\\x3e\\x00";
const MASK =
  "\\xff\\xff\\xff\\xff\\xff\\xfe\\xfe\\x00" + "\\xff".repeat(8) + "\\xfe\\xff\\xff\\xff";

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

test("blink runs Alpine's x86-64 programs by name", { timeout: 900_000 }, async (t) => {
  const { options } = await fixture(t);
  const root = tree({
    "/": lib.install(blink(), busybox()),
    "/alpine": union(
      alpine,
      tree({
        "/usr/bin/blink": select(blink(), "/usr/bin/blink"),
        "/usr/bin/fd": select(fd, "/fd"),
        "/usr/lib/python": python,
        "/usr/lib/check.py": host(new URL("check.py", import.meta.url)),
      }),
    ),
  });
  const guest = await boot(t, root, options);
  await guest.sh(`
    mount -t binfmt_misc binfmt_misc /proc/sys/fs/binfmt_misc
    printf '%s' ':x86_64:M::${MAGIC}:${MASK}:/usr/bin/blink:' > /proc/sys/fs/binfmt_misc/register
    mount -t proc proc /alpine/proc
    mount -t devtmpfs devtmpfs /alpine/dev
  `);
  const x86 = (...argv: string[]) => guest.text(["chroot", "/alpine", ...argv]);

  assert.equal(await x86("/bin/cat", "/etc/alpine-release"), `${ALPINE}\n`);
  assert.equal(await x86("/bin/uname", "-m"), "x86_64\n");
  // apk is a much larger program, with OpenSSL.
  assert.match(await x86("/sbin/apk", "info", "-e", "musl"), /^musl\n$/);

  await t.test("a shell forks, pipes and starts scripts", async () => {
    const script = `
      value=5; (value=6; echo inner $value); echo outer $value
      seq 1 1000 | grep 7 | wc -l
      echo $(echo sub shell) | tr a-z A-Z
      (exit 3) || echo status $?
      trap 'echo caught' USR1; kill -USR1 $$
      printf '#!/bin/sh\necho script $1\n' > /tmp/script; chmod +x /tmp/script; /tmp/script one`;
    assert.equal(
      await x86("/bin/sh", "-c", script),
      "inner 6\nouter 5\n271\nSUB SHELL\nstatus 3\ncaught\nscript one\n",
    );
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
    const python = "/usr/lib/python/bin/python3";
    assert.equal(
      await x86(python, "-W", "ignore", "/usr/lib/check.py"),
      [
        "fork 7",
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
