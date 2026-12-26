// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, uutils } from "../../index.ts";

test("uutils' coreutils runs each command by name", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), uutils()), options, { cpus: 2 });
  const coreutils = (...argv: string[]) => guest.text(["coreutils", ...argv]);
  await guest.fs.writeTextFile("/tmp/numbers", "one\ntwo\nthree\n");
  assert.equal(await coreutils("cat", "numbers"), "one\ntwo\nthree\n");
  // Upstream's tac maps the file.
  assert.equal(await coreutils("tac", "numbers"), "three\ntwo\none\n");
  assert.equal(await guest.sh("cat numbers | coreutils tac"), "three\ntwo\none\n");
  assert.equal(await coreutils("sort", "numbers"), "one\nthree\ntwo\n");
  // Times go through a struct that has padding here.
  await coreutils("touch", "--date=2001-02-03T04:05:06Z", "numbers");
  assert.equal(await guest.text(["stat", "-c", "%Y %s", "numbers"]), "981173106 14\n");
  await coreutils("cp", "--preserve=timestamps", "numbers", "copy");
  assert.equal(await guest.text(["stat", "-c", "%Y", "copy"]), "981173106\n");
  assert.match(await coreutils("ls", "-l", "numbers"), /^-rw-r--r-- 1 .* 14 .* numbers\n$/);

  await t.test("modes, owners and kinds of files", async () => {
    const stat = (format: string, file: string) => coreutils("stat", "-c", format, file);
    await coreutils("chmod", "u=rw,g=r,o=", "numbers");
    await coreutils("chown", "1:2", "numbers");
    assert.equal(await stat("%a %u:%g %s %F", "numbers"), "640 1:2 14 regular file\n");
    await coreutils("chgrp", "3", "numbers");
    assert.equal(await stat("%u:%g", "numbers"), "1:3\n");
    await coreutils("install", "-D", "-m", "751", "numbers", "bin/installed");
    assert.equal(await stat("%a %u", "bin/installed"), "751 0\n");
    await coreutils("mkfifo", "fifo");
    assert.equal(await stat("%F", "fifo"), "fifo\n");
    await coreutils("mknod", "null", "c", "1", "3");
    assert.equal(await stat("%F %t,%T", "null"), "character special file 1,3\n");
  });

  await t.test("the space files take", async () => {
    await guest.sh("mkdir dir; head -c 100000 /dev/zero > dir/file");
    // In memory, a file takes whole pages, of 64 KiB.
    assert.equal(await coreutils("du", "-k", "dir/file"), "128\tdir/file\n");
    assert.equal(await coreutils("du", "-b", "dir/file"), "100000\tdir/file\n");
    assert.match(await coreutils("df", "--output=fstype,target", "dir"), /\ntmpfs +\/tmp\n$/);
    assert.match(await coreutils("df", "-h"), / \/tmp\n/);
    await coreutils("sync", "dir/file");
  });

  await t.test("the machine and its user", async () => {
    await guest.sh("mkdir -p /etc; echo root:x:0:0::/root:/bin/sh > /etc/passwd");
    await guest.sh("echo root:x:0: > /etc/group; echo lowland > /proc/sys/kernel/hostname");
    assert.equal(await coreutils("nproc"), "2\n");
    assert.match(
      await coreutils("uptime"),
      /^ \d\d:\d\d:\d\d +up .*, +0 users?, +load average: \d+\.\d\d, \d+\.\d\d, \d+\.\d\d\n$/,
    );
    assert.equal(await coreutils("hostname"), "lowland\n");
    assert.equal(await coreutils("whoami"), "root\n");
    assert.match(await coreutils("id"), /^uid=0\(root\) gid=0\(root\)/);
    assert.equal(await coreutils("groups", "root"), "root : root\n");
    assert.equal(await coreutils("env", "LOGNAME=someone", "coreutils", "logname"), "someone\n");
  });

  await t.test("run other programs", async () => {
    const code = async (...argv: string[]) =>
      (await guest.run(["coreutils", ...argv], { cwd: "/tmp" })).status.code;
    assert.equal(await coreutils("env", "-i", "A=1", "/usr/bin/coreutils", "env"), "A=1\n");
    assert.equal(await coreutils("nice", "-n", "5", "coreutils", "nice"), "5\n");
    assert.equal(await coreutils("chroot", "/", "sh", "-c", "pwd"), "/\n");
    assert.equal(await coreutils("nohup", "sh", "-c", "kill -HUP $$; echo alive"), "alive\n");
    assert.equal(await code("timeout", "20", "sh", "-c", "exit 3"), 3);
    assert.equal(await code("timeout", "0.2", "sleep", "20"), 124);
    assert.equal(await code("timeout", "-s", "KILL", "0.2", "sleep", "20"), 137);
    // The program ignores SIGTERM, so only the second signal ends it.
    assert.equal(
      await code("timeout", "-k", "0.2", "0.2", "sh", "-c", "trap '' TERM; exec sleep 20"),
      137,
    );
    assert.equal(await guest.sh("sleep 20 & coreutils kill $!; wait $! || echo $?"), "143\n");
  });

  await t.test("in a terminal", async () => {
    const terminal = { rows: 24, columns: 80 };
    const options = { cwd: "/tmp", env: { TERM: "xterm" }, terminal };
    const stty = await guest.spawn(
      ["sh", "-c", "coreutils stty size; coreutils stty -echo; coreutils stty -a"],
      options,
    );
    assert.match(await new Response(stty.stdout).text(), /^24 80\r\n[\s\S]* -echo /);
    await guest.sh("seq 1 100 > long");
    const more = await guest.spawn(["coreutils", "more", "long"], options);
    const screen = new Screen(more);
    await screen.expect(/\b22\b/);
    await screen.type(" ");
    await screen.expect(/\b40\b/);
    await screen.type("q");
    assert.ok((await more.status).success);
    assert.doesNotMatch(screen.output, /\b100\b/);
  });
});
