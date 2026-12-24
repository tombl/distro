// SPDX-License-Identifier: MIT

// The disk the workloads run on, and what the host serves to them.

import { exec, host, merge, symlink, tree } from "../../src/build/index.ts";
import { lib } from "../../src/pkgs/index.ts";
import * as pkgs from "../../src/pkgs/index.ts";
import git_pin from "../../src/pkgs/git/source.json" with { type: "json" };
import sqlite_pin from "../../src/pkgs/sqlite3/source.json" with { type: "json" };
import xz_pin from "../../src/pkgs/xz/source.json" with { type: "json" };
import zlib_pin from "../../src/pkgs/zlib/source.json" with { type: "json" };

/** The benchmark program, for the guest. */
const bench = exec({
  label: "bench.c",
  root: tree({ "/": lib.seed, "/bench.c": host(new URL("bench.c", import.meta.url)) }),
  env: lib.BUILD_ENV,
  argv: ["cc", "-O2", "-Wall", "-o", "/out", "/bench.c"],
});

/** Every input is made once, so both sides read the same bytes. */
export const inputs = exec({
  label: "workload inputs",
  root: merge(
    lib.install(pkgs.busybox(), pkgs.git()),
    tree({
      "/src/git": lib.source(git_pin),
      "/src/sqlite": lib.source(sqlite_pin),
      "/src/xz": lib.source(xz_pin, {
        patches: [host(new URL("../../src/pkgs/xz/patches/wasm-sigmask.patch", import.meta.url))],
      }),
      "/src/zlib": lib.source(zlib_pin),
    }),
  ),
  env: { ...lib.BUILD_ENV, GIT_CONFIG_NOSYSTEM: "1" },
  argv: [
    "sh",
    "-euc",
    `mkdir -p /out/www /tmp/repo
for name in git sqlite xz zlib; do tar czf /out/$name.tar.gz -C /src $name; done
cp -r /src/git/. /tmp/repo
cd /tmp/repo
export GIT_AUTHOR_DATE='1700000000 +0000' GIT_COMMITTER_DATE='1700000000 +0000'
git init -q -b main .
git config user.name bench
git config user.email bench@example.com
git add -A
git commit -q -m sources
git clone -q --bare . /out/repo.git
head -c 1024 /dev/urandom >/out/www/small
head -c 67108864 /dev/zero >/out/www/large`,
  ],
});

/** The packages `apk add` installs, and those they need. */
export const PACKAGES = ["make", "xz", "sqlite3", "jq"] as const;

export const repository = lib.apk.repository([
  pkgs.busybox(),
  pkgs.make(),
  pkgs.xz(),
  pkgs.sqlite3(),
  pkgs.ncurses(),
  pkgs.jq(),
]);

/** Uncompressed, like the root of a build machine. */
export const disk = lib.erofs(
  merge(
    lib.apk.install([
      pkgs.busybox(),
      pkgs.apkTools(),
      pkgs.caCertificates(),
      pkgs.make(),
      pkgs.git(),
    ]),
    pkgs.clang(),
    tree({
      "/etc/resolv.conf": symlink("../proc/net/pnp"),
      "/bench": bench,
      "/inputs": inputs,
      "/work": tree({}),
    }),
  ),
);
