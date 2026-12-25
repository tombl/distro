// SPDX-License-Identifier: MIT

// Runs each package's shell scripts, src/pkgs/*/tests/*-test.sh, in a machine
// that has the package and what the script needs. Set $PACKAGES to a list of
// names to test only those.

import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { build_packages } from "../../../scripts/packages.ts";
import { type Artifact, file, merge, select, tree } from "../src/build/index.ts";
import { type ImageDirectory, writeImage } from "../src/erofs.ts";
import { guestAgent } from "../src/guest/index.ts";
import { blockDevice, bootMachine, consoleDevice, entropyDevice } from "../src/machine/index.ts";
import * as pkgs from "../src/pkgs/index.ts";
import {
  apk,
  closure,
  compile,
  install,
  pkg,
  type Recipe,
  repository,
} from "../src/pkgs/lib/index.ts";
import { utilLinuxTests } from "../src/pkgs/util-linux/recipe.ts";
import { closed_input, console_output } from "./helpers.ts";

interface Setup {
  /** Besides BusyBox. */
  readonly packages: readonly Recipe[];
  readonly files?: Readonly<Record<string, Artifact>>;
  readonly disks?: readonly Artifact[];
}

const beside = (path: string) => file(new URL(`../src/pkgs/${path}`, import.meta.url));
/** A script or program, which has to be executable. */
const run = (path: string) =>
  file(new URL(`../src/pkgs/${path}`, import.meta.url), { mode: 0o755 });

/** Compiles a program for a test, with every warning an error. */
function program(source: string, libraries: readonly Recipe[], flags: string) {
  return select(
    compile({
      name: source,
      version: "test",
      source: tree({ "/main.c": beside(source) }),
      buildDependencies: libraries,
      build: `cc -Wall -Wextra -Werror -o /out/program main.c ${flags}`,
    }),
    "/program",
  );
}

const {
  apkTools,
  bash,
  btop,
  bzip2,
  caCertificates,
  coreutils,
  curl,
  diffutils,
  dropbear,
  erofsUtils,
} = pkgs;
const { findutils, gawk, git, grep, jq, less, lua, make, ncurses, openssl, patch, python3 } = pkgs;
const { quickjs, readline, sed, socat, sqlite3, tar, utilLinux, vim, xz, zlib, zstd } = pkgs;

const util_linux: Setup = {
  packages: [pkgs.file, ncurses, utilLinux],
  files: { "/": utilLinuxTests() },
};

/** An APK that has a script for apk to run. */
const scripted = apk(
  pkg(() => ({
    name: "apk-script-test",
    version: "1",
    description: "Test of scripts in packages",
    license: "MIT",
    files: tree({ "/share/apk-script-test/payload": file("") }),
  }))(),
  { scripts: { "post-install": run("apk-tools/tests/post-install.sh") } },
);

const SETUPS: Readonly<Record<string, Setup>> = {
  "apk-tools/install": {
    packages: [apkTools, caCertificates],
    files: { "/repo": repository([jq(), lua()], { "apk-script-test-1-r0.apk": scripted }) },
  },
  "apk-tools/userland": {
    packages: [apkTools, caCertificates],
    files: { "/repo": repository(closure([bash, coreutils, pkgs.file, openssl, utilLinux])) },
  },
  "bash/smoke": {
    packages: [ncurses, bash],
    files: { "/tests/bash-functional-test.sh": run("bash/tests/functional-test.sh") },
  },
  "bash/repo-test-init.sh": {
    packages: [bzip2, ncurses, bash],
    files: { "/repo-tests/bzip2-roundtrip-test.sh": run("bash/tests/bzip2-roundtrip-test.sh") },
  },
  "bash/interactive": { packages: [ncurses, bash] },
  "btop/functionality": { packages: [ncurses, btop] },
  "busybox/smoke": { packages: [] },
  "busybox/process": { packages: [] },
  "busybox/network": { packages: [] },
  "busybox/shell": { packages: [] },
  "busybox/interactive": { packages: [] },
  "bzip2/roundtrip": { packages: [bzip2] },
  "coreutils/fileops": { packages: [coreutils] },
  "coreutils/textops": { packages: [coreutils] },
  "coreutils/spawn": { packages: [coreutils] },
  "coreutils/programs": { packages: [coreutils] },
  "curl/transfers": { packages: [caCertificates, curl] },
  "diffutils/functionality": { packages: [coreutils, diffutils] },
  "dropbear/session": {
    packages: [dropbear],
    files: { "/bin/tcp-spawn": program("dropbear/tests/tcp-spawn.c", [], "-Wno-unused-parameter") },
  },
  "erofs-utils/image": {
    packages: [erofsUtils],
    disks: [file(new Uint8Array(32 * 1024 * 1024))],
  },
  "file/detect": {
    packages: [pkgs.file],
    files: {
      "/fixtures/hello.txt": file("hello, this is plain ascii text\n"),
      "/fixtures/hello.gz": file(gzipSync("hello gzip payload\n")),
    },
  },
  "findutils/functionality": { packages: [findutils] },
  "gawk/functionality": { packages: [gawk] },
  "git/workflow": { packages: [caCertificates, git] },
  "git/packing": { packages: [caCertificates, git] },
  "git/remote": { packages: [caCertificates, git] },
  "grep/functionality": { packages: [grep] },
  "jq/filters": { packages: [jq] },
  "less/functionality": { packages: [ncurses, less] },
  "lua/language": {
    packages: [lua],
    files: { "/usr/share/lua/5.4/guest_test.lua": file("return { answer = 42 }\n") },
  },
  "make/functionality": { packages: [make] },
  "ncurses/ncurses": {
    packages: [ncurses],
    files: {
      "/bin/ncurses-test": program("ncurses/tests/ncurses-test.c", [ncurses], "-lncursesw"),
    },
  },
  "openssl/cli": {
    packages: [caCertificates, openssl],
    files: {
      "/bin/handshake": program("openssl/tests/handshake.c", [openssl], "-lssl -lcrypto"),
    },
  },
  "patch/functionality": { packages: [patch] },
  "python3/python3": { packages: [caCertificates, ncurses, openssl, python3] },
  "python3/dates": { packages: [ncurses, openssl, python3] },
  "quickjs/language": { packages: [quickjs] },
  "readline/readline": {
    packages: [ncurses],
    files: {
      "/bin/readline-echo": program(
        "readline/tests/readline-echo.c",
        [ncurses, readline],
        "-lreadline -lncursesw",
      ),
    },
  },
  "sed/functionality": { packages: [sed] },
  "socat/addresses": { packages: [socat] },
  "sqlite3/sqlite3": { packages: [ncurses, sqlite3] },
  "tar/functionality": { packages: [bzip2, xz, zstd, tar] },
  "util-linux/text": util_linux,
  "util-linux/spawn": util_linux,
  "util-linux/pty": util_linux,
  "util-linux/programs": util_linux,
  "vim/editing": { packages: [ncurses, vim] },
  "xz/roundtrip": { packages: [xz] },
  "zlib/roundtrip": {
    packages: [],
    files: { "/bin/roundtrip": program("zlib/tests/roundtrip.c", [zlib], "-lz") },
  },
  "zstd/roundtrip": { packages: [zstd] },
};

async function writable_disk(contents: Blob) {
  const bytes = new Uint8Array(await contents.arrayBuffer());
  return blockDevice({
    capacity: bytes.length,
    read(offset, target) {
      target.set(bytes.subarray(offset, offset + target.length));
      return target.length;
    },
    write(offset, data) {
      bytes.set(data, offset);
      return data.length;
    },
  });
}

const DEVICE_LINKS = `#!/bin/sh -e
ln -snf /proc/self/fd /dev/fd
ln -snf /proc/self/fd/0 /dev/stdin
ln -snf /proc/self/fd/1 /dev/stdout
ln -snf /proc/self/fd/2 /dev/stderr
`;

const chosen = process.env.PACKAGES?.split(" ");
for (const [name, { packages, files = {}, disks = [] }] of Object.entries(SETUPS)) {
  const [name_of_package, script] = name.split("/") as [string, string];
  if (chosen && !chosen.includes(name_of_package)) continue;
  test(name, async () => {
    const root = merge(
      install([pkgs.busybox, ...packages]),
      tree(files),
      tree({
        "/test.sh": run(
          `${name_of_package}/tests/${script.endsWith(".sh") ? script : `${script}-test.sh`}`,
        ),
        "/vm-test-setup-dev-fd": file(DEVICE_LINKS, { mode: 0o755 }),
        ...Object.fromEntries(
          ["dev", "mnt", "proc", "root", "run", "sys", "tmp"].map((path) => [`/${path}`, tree({})]),
        ),
      }),
    );
    const parts = Object.fromEntries(disks.map((disk, i) => [`/${i}`, disk]));
    const built = (await build_packages(
      tree({ "/root": root, "/disks": tree(parts) }),
    )) as ImageDirectory;
    const image = writeImage(built.entries.get("root") as ImageDirectory, {
      label: "LOWLAND_ROOT",
    });
    const extra = [...(built.entries.get("disks") as ImageDirectory).entries.values()];
    const disk_images = [
      image,
      ...extra.map((disk) => (disk.type === "file" ? disk.data : new Blob())),
    ];
    const agent = guestAgent();
    const machine = await bootMachine({
      cpus: 1,
      plugins: [
        // The scripts expect the first of their own disks to be /dev/vdb.
        ...(await Promise.all(disk_images.map(writable_disk))),
        agent,
        entropyDevice(),
        consoleDevice(closed_input(), console_output()),
      ],
    });
    try {
      // The scripts mount what they need, and give up if it is there already.
      const child = await agent.exec(["sh", "-c", "umount -l /proc /sys /dev; exec /test.sh"], {
        cwd: "/",
        env: { HOME: "/", TERM: "linux" },
      });
      await child.stdin.close();
      const [status] = await Promise.all([
        child.status,
        child.stdout.pipeTo(console_output()),
        child.stderr.pipeTo(console_output()),
      ]);
      assert.deepEqual([status.code, status.signal], [0, null]);
    } finally {
      machine.close();
      await machine.closed;
    }
  });
}
