// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { build } from "../../../build/index.ts";
import { busybox, coreutils, lib } from "../../index.ts";

const PROGRAMS = `
[ arch b2sum base32 base64 basename basenc cat chcon chgrp chmod chown chroot cksum comm cp csplit
cut date dd df dir dircolors dirname du echo env expand expr factor false fmt fold groups head
hostid hostname id install join kill link ln logname ls md5sum mkdir mkfifo mknod mktemp mv nice nl
nohup nproc numfmt od paste pathchk pinky pr printenv printf ptx pwd readlink realpath rm rmdir
runcon seq sha1sum sha224sum sha256sum sha384sum sha512sum shred shuf sleep sort split stat stty sum
sync tac tail tee test timeout touch tr true truncate tsort tty uname unexpand uniq unlink uptime
users vdir wc who whoami yes
`
  .trim()
  .split(/\s+/);

test("every program is there, and takes the place of BusyBox's", async (t) => {
  const { options } = await fixture(t);
  const result = await build(lib.install(busybox(), coreutils()), options);
  for (const name of PROGRAMS) {
    const program = new Uint8Array(await (await result.read(`/usr/bin/${name}`)).arrayBuffer());
    assert.deepEqual([...program.subarray(0, 4)], [...Buffer.from("\0asm")], name);
  }
});

test("coreutils work on files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, coreutils(), options);
  const run = (command: string) => guest.text(command.split(" "));
  assert.match(await run("ls --version"), /^ls \(GNU coreutils\) 9\.7\n/);
  assert.equal(await run("arch"), await run("uname -m"));
  assert.equal(await run("hostname"), await run("uname -n"));

  await run("mkdir -p a/b/c");
  await guest.fs.writeTextFile("/tmp/a/file", "the quick brown fox\n");
  await run("cp -r a copy");
  await run("mv copy/file copy/moved");
  await run("ln -s moved copy/link");
  await run("chmod 640 copy/moved");
  assert.equal(await run("ls -R copy"), "copy:\nb\nlink\nmoved\n\ncopy/b:\nc\n\ncopy/b/c:\n");
  assert.equal(await run("readlink copy/link"), "moved\n");
  assert.equal(await run("cat copy/link"), "the quick brown fox\n");
  assert.equal(await run("stat -c %a:%s copy/moved"), "640:20\n");
  await run("dd if=a/file of=dd bs=4 status=none");
  assert.equal(await guest.fs.readTextFile("/tmp/dd"), "the quick brown fox\n");
  assert.match(await run("du -s a"), /^\d+\ta\n$/);
  assert.match(await run("df /tmp"), /^Filesystem .*\ntmpfs /);
  await run("rm -r a");
  assert.equal(await run("ls"), "copy\ndd\n");
});

test("mkdir and install make directories from one they cannot read", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), coreutils()), options);
  const make = (command: string) => `
    mkdir -p top/work && chown -R 1000 top && chmod 777 .
    cd top/work && chmod 311 . ..
    /usr/bin/chroot --userspec=1000:1000 / sh -c 'cd /tmp/top/work && ${command} here/a /tmp/there/b here/c'
    ls here /tmp/there; rm -r /tmp/there; rm -r /tmp/top`;
  for (const command of ["mkdir -p", "install -d"])
    assert.equal(await guest.sh(make(command)), "/tmp/there:\nb\n\nhere:\na\nc\n", command);
});

test("coreutils work on text", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), coreutils()), options);
  const cases: [command: string, output: string][] = [
    ["seq 1 100 | wc -lw", "    100     100\n"],
    ["seq 1 100 | head -n1", "1\n"],
    ["seq 1 100 | tail -n1", "100\n"],
    ["printf '%s\\n' 10 1 2 2 10 1 | sort -n | uniq -c", "      2 1\n      2 2\n      2 10\n"],
    ["printf 'a:b:c\\nd:e:f\\n' | cut -d: -f2", "b\ne\n"],
    ["echo abc | tr '[:lower:]' '[:upper:]'", "ABC\n"],
    ["seq 2 >l; seq 3 4 >r; paste l r", "1\t3\n2\t4\n"],
    ["expr 6 '*' 7", "42\n"],
    ["env printf '%03d-%s\\n' 7 hi", "007-hi\n"],
    ["env -i A=b env", "A=b\n"],
    ["date -u -d @0 +%F", "1970-01-01\n"],
    ["date -u -d '2000-02-28 +1 day' +%F", "2000-02-29\n"],
    ["factor 18446744073709551617", "18446744073709551617: 274177 67280421310721\n"],
    ["echo x | sha256sum", "73cb3858a687a8494ca3323053016282f3dad39d42cf62ca4e79dda2aac7d9ac  -\n"],
    ["echo x >f; sha256sum f >sum; sha256sum -c sum", "f: OK\n"],
  ];
  for (const [command, output] of cases)
    await t.test(command, async () => assert.equal(await guest.sh(command), output));

  await t.test("sha256sum notices a changed file", async () => {
    const script = "echo x >f; sha256sum f >sum; echo y >f; sha256sum --status -c sum";
    const { status } = await guest.run(["sh", "-c", script], { cwd: "/tmp" });
    assert.equal(status.code, 1);
  });

  await t.test("sort merges more than fits in its buffer", async () => {
    const sorted = await guest.sh(
      "seq 50000 | shuf | sort -n -S 64k -T /tmp | md5sum; seq 50000 | md5sum",
    );
    const [first, second] = sorted.split("\n");
    assert.equal(first, second);
  });
});

test("coreutils start other programs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), coreutils()), options);

  await t.test("timeout passes on output and status", async () => {
    assert.equal(await guest.sh("timeout 10 seq 1 3"), "1\n2\n3\n");
    assert.equal((await guest.run(["timeout", "10", "false"])).status.code, 1);
    assert.equal((await guest.run(["timeout", "10", "missing"])).status.code, 127);
  });

  await t.test("timeout ends a program that takes too long", async () => {
    const started = performance.now();
    assert.equal((await guest.run(["timeout", "1", "sleep", "30"])).status.code, 124);
    const elapsed = performance.now() - started;
    assert.ok(elapsed > 900 && elapsed < 10_000, `${elapsed} ms`);
  });

  await t.test("split sends its parts to a command", async () => {
    await guest.sh("seq 4 | split -l 2 --filter='tac >$FILE' - part-");
    assert.equal(await guest.sh("cat part-aa part-ab"), "2\n1\n4\n3\n");
  });

  await t.test("sort compresses its temporary files", async () => {
    // It writes each file through the program, and reads it back with -d.
    const script = '#!/bin/sh\necho "$*" >>/tmp/ran\nexec gzip "$@"\n';
    await guest.fs.writeTextFile("/tmp/compress", script, { mode: 0o755 });
    await guest.sh("seq -w 20000 >sorted; tac sorted >reversed");
    await guest.sh("sort -S 64k --compress-program=./compress reversed | cmp - sorted");
    assert.equal(await guest.sh("sort -u ran"), "\n-d\n");
    const missing = await guest.run(
      ["sort", "-S", "64k", "--compress-program=missing", "reversed"],
      {
        cwd: "/tmp",
      },
    );
    assert.equal(missing.status.code, 2);
    assert.match(new TextDecoder().decode(missing.stderr), /couldn't execute compress program/);
  });

  await t.test("install strips with the given program", async () => {
    await guest.fs.writeTextFile("/tmp/strip", '#!/bin/sh\necho stripped >"$1"\n', { mode: 0o755 });
    await guest.fs.writeTextFile("/tmp/program", "program\n");
    await guest.sh("install -s --strip-program=./strip -m 750 program installed");
    assert.equal(await guest.sh("cat installed; stat -c %a installed"), "stripped\n750\n");
  });

  await t.test("nice, nohup, env and chroot run commands", async () => {
    assert.equal(await guest.sh("nice -n 5 nice"), "5\n");
    assert.equal(await guest.sh("env -C / nohup pwd </dev/null"), "/\n");
    assert.equal(await guest.sh("chroot / echo inside"), "inside\n");
  });
});
