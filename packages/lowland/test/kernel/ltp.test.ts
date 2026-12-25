// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { exec, file, host, select, symlink, tree } from "../../src/build/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { lib } from "../../src/pkgs/index.ts";
import { Console, pack } from "./probe.ts";

// Tests of the Linux Test Project, as <directory>/<name> in its
// testcases/kernel/syscalls.

const FILESYSTEM = [
  "chdir/chdir02",
  "chmod/chmod01",
  "chmod/chmod03",
  "chmod/chmod05",
  "chmod/chmod07",
  "chmod/chmod08",
  "close/close01",
  "close/close02",
  "creat/creat01",
  "creat/creat03",
  "creat/creat05",
  "creat/creat08",
  "dup/dup01",
  "dup/dup02",
  "dup/dup03",
  "dup/dup04",
  "dup/dup05",
  "dup/dup06",
  "dup/dup07",
  "dup2/dup201",
  "dup2/dup202",
  "dup2/dup203",
  "dup2/dup206",
  "dup3/dup3_01",
  "dup3/dup3_02",
  "fchdir/fchdir01",
  "fchdir/fchdir02",
  "fchdir/fchdir03",
  "fchmod/fchmod01",
  "fchmod/fchmod02",
  "fchmod/fchmod03",
  "fchmod/fchmod04",
  "fchmod/fchmod05",
  "fchmod/fchmod06",
  "fstat/fstat02",
  // getcwd01 reports TFAIL on the current kernel.
  "getcwd/getcwd02",
  "getcwd/getcwd03",
  "link/link02",
  "link/link05",
  "link/link08",
  "lseek/lseek01",
  "lseek/lseek02",
  "lseek/lseek07",
  // lseek11 reports TCONF on the current kernel.
  "mkdir/mkdir02",
  "mkdir/mkdir04",
  "mkdir/mkdir05",
  "open/open01",
  "open/open02",
  "open/open03",
  "open/open04",
  "open/open06",
  "open/open07",
  "open/open09",
  "open/open10",
  "open/open11",
  "open/open15",
  "read/read01",
  "read/read03",
  "read/read04",
  "rename/rename09",
  "rename/rename11",
  "stat/stat01",
  "stat/stat02",
  "symlink/symlink02",
  "symlink/symlink04",
  "truncate/truncate02",
  "unlink/unlink05",
  "unlink/unlink10",
  "write/write01",
  "write/write02",
  "write/write04",
  "write/write06",
];

const PROCESS = [
  // brk01 fails on the current kernel.
  // clock_gettime01 fails on the current kernel.
  "clock_gettime/clock_gettime04",
  "getcpu/getcpu01",
  "getegid/getegid01",
  "getegid/getegid02",
  "geteuid/geteuid01",
  "geteuid/geteuid02",
  "getgid/getgid01",
  "getgid/getgid03",
  "getgroups/getgroups01",
  "getgroups/getgroups03",
  "getpgid/getpgid02",
  "getppid/getppid01",
  "getpriority/getpriority01",
  "getpriority/getpriority02",
  // getrandom01 fails on the current kernel.
  "getrandom/getrandom02",
  "getrandom/getrandom03",
  "getrandom/getrandom04",
  "getrandom/getrandom05",
  "getrlimit/getrlimit01",
  "getrlimit/getrlimit02",
  "getrlimit/getrlimit03",
  "getrusage/getrusage01",
  "getrusage/getrusage02",
  "gettid/gettid01",
  "gettid/gettid02",
  "gettimeofday/gettimeofday01",
  "gettimeofday/gettimeofday02",
  "getuid/getuid01",
  "getuid/getuid03",
  "getsid/getsid02",
  "nice/nice01",
  "nice/nice02",
  "nice/nice04",
  "sched_getscheduler/sched_getscheduler01",
  "sched_getscheduler/sched_getscheduler02",
  "setpgid/setpgid02",
  // needs_checkpoints requires shared memory, which wasm lacks.
  "setpriority/setpriority02",
  "sysinfo/sysinfo01",
  "time/time01",
  "uname/uname01",
  "uname/uname04",
  "wait/wait01",
];

const configured = exec({
  label: "configure ltp",
  root: tree({
    "/": lib.seed,
    "/src": lib.source(
      {
        url: "https://github.com/linux-test-project/ltp/releases/download/20260529/ltp-full-20260529.tar.xz",
        integrity: "sha256-aF2DxuNwrAkgH7eVk0Evho/gMe4okOIEtXJ/7c9R+0c=",
      },
      { patches: [host(new URL("ltp/forkless-library.patch", import.meta.url))] },
    ),
    // configure needs one, though these tests use no library it could find.
    "/usr/local/bin/pkg-config": file('#!/bin/sh\n[ "$1" = --atleast-pkgconfig-version ]\n', {
      mode: 0o755,
    }),
  }),
  env: lib.BUILD_ENV,
  cwd: "/src",
  argv: [
    "sh",
    "-ec",
    `target=$(cc -print-target-triple)
./configure --build="$target" --host="$target" CC=cc AR=ar RANLIB=ranlib \\
  --without-numa --without-tirpc --without-modules --with-python=no --with-perl=no
(cd lib && sh ./gen_version.sh)
mkdir -p /out/testcases/kernel
mv lib libs include /out
mv testcases/kernel/syscalls /out/testcases/kernel`,
  ],
});

const programs = exec({
  label: "ltp",
  root: tree({
    "/": lib.seed,
    "/src": configured,
    "/wasm-compat.h": host(new URL("ltp/wasm-compat.h", import.meta.url)),
    "/tests": file([...FILESYSTEM, ...PROCESS].join("\n") + "\n"),
  }),
  env: {
    ...lib.BUILD_ENV,
    CFLAGS:
      "-O2 -fno-strict-aliasing -std=gnu99 -w -include /wasm-compat.h -I/src/include -I/src/include/old",
  },
  cwd: "/src",
  argv: [
    "sh",
    "-ec",
    `mkdir /out /tmp/objects
cd /tmp/objects
ls /src/lib/*.c /src/libs/vdso/*.c | xargs -P "$CORES" -n 4 cc $CFLAGS -I/src/lib -DLTPLIB -c
ar rcs /tmp/libltp.a *.o
cd /src/testcases/kernel/syscalls
xargs -P "$CORES" -n 1 sh -ec '
  case $1 in
  open/*) set -- "$1" -D_FILE_OFFSET_BITS=64 -D_LARGEFILE_SOURCE ;;
  getrlimit/getrlimit03) set -- "$1" -D_LARGEFILE64_SOURCE ;;
  uname/uname04) set -- "$1" -D_GNU_SOURCE ;;
  esac
  test=$1
  shift
  cc $CFLAGS -Iutils "$@" -o "/out/\${test##*/}" "$test.c" /tmp/libltp.a
' sh </tests`,
  ],
});

let packed: Promise<Uint8Array> | undefined;

function initramfs() {
  return (packed ??= pack(
    tree({
      "/ltp": programs,
      "/tmp": tree({}),
      "/etc/passwd": file(
        "root:x:0:0:root:/root:/bin/sh\nnobody:x:65534:65534:nobody:/:/bin/false\n",
      ),
      "/etc/group": file("root:x:0:\nusers:x:100:\nnobody:x:65534:\n"),
      // Some tests format a disk.
      "/bin/busybox": select(lib.seed, "/bin/busybox"),
      "/bin/sh": symlink("busybox"),
      "/bin/mkfs.ext2": symlink("busybox"),
    }),
  ));
}

for (const [name, tests] of [
  ["filesystem", FILESYSTEM],
  ["process", PROCESS],
] as const) {
  test(`LTP ${name} tests`, async (t) => {
    const agent = guestAgent();
    await using machine = await bootMachine({
      cpus: 1,
      initramfs: [await initramfs()],
      devices: [
        agent,
        new Console().device,
        blockDevice(memoryStorage(new Uint8Array(320 * 1024 * 1024), { writable: true })),
      ],
      signal: t.signal,
    });
    const guest = await agent.init(machine);
    for (const path of tests) {
      const program = path.slice(path.indexOf("/") + 1);
      await t.test(program, async () => {
        const child = await guest.spawn([`/ltp/${program}`], {
          cwd: "/tmp",
          env: {
            LTP_COLORIZE_OUTPUT: "n",
            LTP_VIRT_OVERRIDE: "wasm",
            LTP_DEV: "/dev/vda",
            LTP_DEV_FS_TYPE: "ext2",
          },
          stdio: ["null", "pipe", "stdout"],
          signal: AbortSignal.timeout(60_000),
        });
        const output = await new Response(child.stdout).text();
        assert.deepEqual(await child.status, { success: true, code: 0, signal: null }, output);
        // A test that skips everything also exits with 0.
        assert.match(output, /TPASS/);
      });
    }
  });
}
