// SPDX-License-Identifier: MIT

// Runs the shell tests of the Nix packages, unchanged, on the packages the
// recipes built. $NIX_PACKAGES is the by-name directory they come from.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { type Artifact, file, merge, select, tree } from "../../src/build/index.ts";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import * as pkgs from "../../src/pkgs/index.ts";
import { fixture } from "./fixture.ts";
import { boot } from "./guest.ts";

const DIRECTORY = process.env.NIX_PACKAGES;
if (!DIRECTORY) throw new Error("set NIX_PACKAGES");

const { bash, btop, busybox, bzip2, caCertificates, coreutils, curl, diffutils, erofsUtils } = pkgs;
const { findutils, gawk, git, grep, jq, less, lua, make, ncurses, openssl, patch, python3 } = pkgs;
const { quickjs, sed, socat, sqlite3, tar, utilLinux, vim, xz, zstd } = pkgs;

const sh = busybox();
const helpers = ["fileutils", "pager", "switch_root", "ttymsg", "sulogin", "mount_context_mount"];

interface Setup {
  readonly packages: readonly pkgs.Package[];
  /** Further files, and scripts beside the test by the path they go to. */
  readonly files?: Readonly<Record<string, Artifact>>;
  readonly scripts?: Readonly<Record<string, string>>;
  /** The size of an empty second disk. */
  readonly disk?: number;
}

// The tests of clang, dropbear, ncurses, openssl, readline and zlib that run a
// program compiled for the test are left out, and so are erofs-utils' images.
const SETUPS: Readonly<Record<string, Setup>> = {
  "bash/smoke-test.sh": {
    packages: [ncurses(), bash()],
    scripts: { "/tests/bash-functional-test.sh": "functional-test.sh" },
  },
  "bash/repo-test-init.sh": {
    packages: [bzip2(), ncurses(), bash()],
    scripts: { "/repo-tests/bzip2-roundtrip-test.sh": "bzip2-roundtrip-test.sh" },
  },
  "bash/interactive-test.sh": { packages: [ncurses(), bash()] },
  "btop/functionality-test.sh": { packages: [ncurses(), btop()] },
  "busybox/smoke-test.sh": { packages: [] },
  "busybox/process-test.sh": { packages: [] },
  "busybox/network-test.sh": { packages: [] },
  "busybox/shell-test.sh": { packages: [] },
  "busybox/interactive-test.sh": { packages: [] },
  "bzip2/roundtrip-test.sh": { packages: [bzip2()] },
  "coreutils/fileops-test.sh": { packages: [coreutils()] },
  "coreutils/textops-test.sh": { packages: [coreutils()] },
  "coreutils/spawn-test.sh": { packages: [coreutils()] },
  "coreutils/programs-test.sh": { packages: [coreutils()] },
  "curl/tests/transfers-test.sh": { packages: [caCertificates(), curl(), curl().dev] },
  "diffutils/functionality-test.sh": { packages: [coreutils(), diffutils()] },
  "erofs-utils/image-test.sh": { packages: [erofsUtils()], disk: 32 * 1024 * 1024 },
  "file/detect-test.sh": {
    packages: [pkgs.file()],
    files: {
      "/fixtures/hello.txt": file("hello, this is plain ascii text\n"),
      "/fixtures/hello.gz": file(gzipSync("hello gzip payload\n")),
    },
  },
  "findutils/functionality-test.sh": { packages: [findutils()] },
  "gawk/functionality-test.sh": { packages: [gawk()] },
  "git/workflow-test.sh": { packages: [caCertificates(), git()] },
  "git/packing-test.sh": { packages: [caCertificates(), git()] },
  "git/remote-test.sh": { packages: [caCertificates(), git()] },
  "grep/functionality-test.sh": { packages: [grep()] },
  "jq/filters-test.sh": { packages: [jq()] },
  "less/functionality-test.sh": { packages: [ncurses(), less()] },
  "lua/language-test.sh": {
    packages: [lua()],
    files: { "/usr/share/lua/5.4/guest_test.lua": file("return { answer = 42 }\n") },
  },
  "make/functionality-test.sh": { packages: [make()] },
  "patch/functionality-test.sh": { packages: [patch()] },
  "python3/python3-test.sh": { packages: [caCertificates(), ncurses(), openssl(), python3()] },
  "quickjs/language-test.sh": { packages: [quickjs()] },
  "sed/functionality-test.sh": { packages: [sed()] },
  "socat/tests/addresses-test.sh": { packages: [socat()] },
  "sqlite3/sqlite3-test.sh": { packages: [ncurses(), sqlite3()] },
  "tar/functionality-test.sh": { packages: [bzip2(), xz(), zstd(), tar()] },
  "vim/editing-test.sh": { packages: [ncurses(), vim()] },
  "xz/roundtrip-test.sh": { packages: [xz()] },
  "zstd/roundtrip-test.sh": { packages: [zstd()] },
  ...Object.fromEntries(
    ["text", "spawn", "pty", "programs"].map((name) => [
      `util-linux/${name}-test.sh`,
      {
        packages: [pkgs.file(), ncurses(), utilLinux()],
        files: Object.fromEntries(
          helpers.map((helper) => [
            `/test_${helper}`,
            select(utilLinux().tests, `/usr/libexec/util-linux-tests/test_${helper}`),
          ]),
        ),
      },
    ]),
  ),
};

for (const [name, { packages, files = {}, scripts = {}, disk }] of Object.entries(SETUPS))
  test(name, async (t) => {
    const { options } = await fixture(t);
    const [pkg] = name.split("/") as [string];
    const script = async (path: string) =>
      file(await readFile(join(DIRECTORY, path)), { mode: 0o755 });
    const extra: Record<string, Artifact> = { ...files, "/init": await script(name) };
    for (const [path, from] of Object.entries(scripts))
      extra[path] = await script(`${pkg}/${from}`);
    extra["/vm-test-setup-dev-fd"] = file(
      "#!/bin/sh\nset -e\nln -snf /proc/self/fd /dev/fd\n" +
        ["stdin", "stdout", "stderr"]
          .map((to, fd) => `ln -snf /proc/self/fd/${fd} /dev/${to}\n`)
          .join(""),
      { mode: 0o755 },
    );
    // Nix installs most packages in /, not /usr. Have both.
    const installed = pkgs.lib.install(sh, ...packages);
    const usr = packages
      .filter(({ name }) => name !== "ca-certificates")
      .map(({ output }) => select(output, "/usr"));
    const root = merge(installed, ...usr, tree(extra));
    const devices = disk
      ? [blockDevice(memoryStorage(new Uint8Array(disk), { writable: true }))]
      : [];
    const guest = await boot(t, root, options, { devices });
    // These scripts start as the first program, and mount what they need.
    const start = "umount -l /proc /sys /dev; exec /init";
    const { status, stdout, stderr } = await guest.run(["/bin/busybox", "sh", "-c", start], {
      cwd: "/",
      env: { HOME: "/", TERM: "linux" },
    });
    const text = new TextDecoder();
    assert.ok(
      status.success,
      `exited ${status.code ?? status.signal}\n${text.decode(stdout)}${text.decode(stderr)}`,
    );
  });
