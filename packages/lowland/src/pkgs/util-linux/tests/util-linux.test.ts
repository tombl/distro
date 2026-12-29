// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { exists, read, run, start, TESTS } from "./helpers.ts";

const PROGRAMS = `
addpart agetty bits blkdiscard blkid blkpr blkzone blockdev cal cfdisk choom chrt colcrt colrm
column copyfilerange ctrlaltdel delpart dmesg exch fadvise fallocate fdisk fincore findfs findmnt
flock fsck fsck.cramfs fsck.minix fsfreeze fstrim getino getopt hardlink hexdump ionice irqtop
isosize kill last lastb lastlog2 linux32 linux64 logger look losetup lsblk lsclocks lscpu lsfd
lsirq lslocks lslogins lsmem lsns mcookie mesg mkfs mkfs.bfs mkfs.cramfs mkfs.minix mkswap more
mount mountpoint namei nologin nsenter partx pipesz pivot_root prlimit readprofile rename renice
resizepart rev script scriptlive scriptreplay setarch setpgid setsid setterm sfdisk sulogin
swaplabel switch_root taskset ul umount uname26 unshare utmpdump uuidd uuidgen uuidparse waitpid
wall whereis wipefs
`
  .trim()
  .split(/\s+/);

// These are for what the kernel lacks. BusyBox has some of them too.
const DISABLED = `
swapon swapoff eject ldattach ipcmk ipcrm ipcs lsipc coresched uclampset zramctl rfkill wdctl
hwclock rtcwake chmem chcpu
`
  .trim()
  .split(/\s+/);

test("util-linux has the programs that work here, and takes the place of BusyBox's", async (t) => {
  const guest = await start(t);
  for (const name of PROGRAMS) {
    const path = `/usr/bin/${name}`;
    const { isFile, mode } = await guest.fs.stat(path);
    assert.ok(isFile && mode & 0o111, name);
    assert.notEqual(await guest.fs.realPath(path), "/usr/bin/busybox", name);
  }
  assert.match(await guest.text(["mount", "--version"]), /util-linux/);

  assert.equal(await exists(guest, "/proc/sysvipc"), false);
  for (const name of DISABLED) {
    for (const directory of ["/usr/bin", "/usr/sbin"]) {
      const path = `${directory}/${name}`;
      if (await exists(guest, path))
        assert.equal(await guest.fs.realPath(path), "/usr/bin/busybox", path);
    }
  }
});

test("util-linux shows logs, profiles, limits and the page cache", async (t) => {
  const guest = await start(t);

  await t.test("dmesg reads a saved log", async () => {
    await guest.fs.writeTextFile("/tmp/log", "6,1,1000,-;a saved message\n");
    assert.match(await guest.text(["dmesg", "--file", "log"]), /a saved message/);
    // Longer than a page.
    const line = `${"x".repeat(70_000)}\n`;
    await guest.fs.writeTextFile("/tmp/long", line);
    assert.equal(await guest.text(["dmesg", "--raw", "--file", "long"]), line);
    await guest.fs.writeTextFile("/tmp/empty", "");
    assert.notEqual((await run(guest, ["dmesg", "--file", "empty"])).status, 0);
  });

  await t.test("readprofile reads a compressed map", async () => {
    const map = "00000010 T _stext\n00000020 T a_symbol\n00000030 T _etext\n";
    await guest.fs.writeTextFile("/tmp/System.map", map);
    await guest.text(["gzip", "System.map"]);
    // Its steps are of 16 bytes, and it counted 7 in the first.
    await guest.fs.writeFile("/tmp/profile", new Uint8Array(new Uint32Array([16, 7]).buffer));
    const argv = ["readprofile", "-m", "System.map.gz", "-p", "profile"];
    const { out, status } = await run(guest, argv);
    assert.equal(status, 0);
    assert.match(out, /a_symbol/);

    // Without an input and output, its pipe to zcat gets their numbers. It
    // gets as far as writing its result.
    const closed = `exec 0<&- 1>&-; ${argv.join(" ")}`;
    assert.deepEqual(await run(guest, ["sh", "-c", closed]), {
      out: "",
      err: "readprofile: write error\n",
      status: 1,
    });
  });

  await t.test("fincore and fadvise see the page cache", async () => {
    await guest.fs.writeTextFile("/tmp/cached", "some cached text\n");
    await guest.text(["cat", "cached"]);
    for (const option of [[], ["--cachestat"]]) {
      const argv = ["fincore", ...option, "-n", "-b", "-o", "FILE,PAGES,RES", "cached"];
      const [file, pages, bytes] = (await guest.text(argv)).trim().split(/\s+/);
      assert.equal(file, "cached");
      assert.ok(Number(pages) >= 1 && Number(bytes) >= 17, `${pages} pages, ${bytes} bytes`);
    }
    await guest.text(["fadvise", "-a", "dontneed", "cached"]);
  });

  await t.test("prlimit shows limits", async () => {
    assert.match(await guest.text(["prlimit"]), /^NOFILE /m);
  });
});

test("upstream's test programs pass", async (t) => {
  const guest = await start(t);

  await t.test("for signalfd and timerfd", async () => {
    assert.equal((await run(guest, [`${TESTS}/test_fd_events`])).status, 0);
  });

  await t.test("for starting a pager", async () => {
    await guest.fs.writeTextFile(
      "/tmp/pager",
      '#!/bin/sh\necho "LESS=$LESS LV=$LV" >/tmp/pager-env\ncat >/tmp/paged\n',
      { mode: 0o755 },
    );
    // It only starts one on a terminal.
    const child = await guest.spawn([`${TESTS}/test_pager`], {
      env: { PAGER: "/tmp/pager", TERM: "linux" },
      terminal: true,
    });
    const output = await new Response(child.stdout).text();
    assert.equal((await child.status).code, 0, output);
    assert.equal(await read(guest, "/tmp/pager-env"), "LESS=FRSX LV=-c\n");
    assert.match(await read(guest, "/tmp/paged"), /^254$/m);
  });

  await t.test("for opening a path as the user", async () => {
    const restricted = (path: string) =>
      guest.text([`${TESTS}/test_fileutils`, "--restricted-path", "1000", path]);
    await guest.sh(`
      echo text >public
      mkdir -m 700 private
      echo text >private/file`);
    assert.equal(
      await restricted("/tmp/public"),
      "parent=1000:0 access=0 errno=0 result=1000:1000:/tmp/public\n",
    );
    assert.equal(
      await restricted("/tmp/private/file"),
      "parent=1000:0 access=0 errno=13 result=(null)\n",
    );
  });

  await t.test("for writing to a slow terminal", async () => {
    for (let round = 0; round < 3; round++)
      assert.match(await guest.text([`${TESTS}/test_ttymsg`]), /payload=yes fd-leak=no/);
  });

  await t.test("for switch_root and sulogin", async () => {
    assert.match(await guest.text([`${TESTS}/test_switch_root`]), /concurrent=yes/);
    assert.match(await guest.text([`${TESTS}/test_sulogin`]), /consoles=(3,7|7,3)/);
  });
});
