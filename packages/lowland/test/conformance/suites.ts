// SPDX-License-Identifier: MIT

// The suites, compiled for the guest.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Artifact, exec, file, host, merge, symlink, tree } from "../../src/build/index.ts";
import { busybox, lib } from "../../src/pkgs/index.ts";
import sources from "./sources.json" with { type: "json" };

export const SUITES = ["libc-test", "posix", "ltp"] as const;
export type Suite = (typeof SUITES)[number];

/** Upstream has no releases, and packs its snapshots differently each time, so pin a commit. */
function libc_test(): Artifact {
  const { url, rev } = sources["libc-test"];
  const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "lowland");
  const directory = join(cache, `libc-test-${rev}`);
  if (!existsSync(directory)) {
    const partial = `${directory}.${process.pid}`;
    mkdirSync(partial, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-C", partial, ...args]);
    git("init", "--quiet");
    git("fetch", "--quiet", "--depth=1", url, rev);
    git("checkout", "--quiet", "FETCH_HEAD");
    rmSync(join(partial, ".git"), { recursive: true });
    renameSync(partial, directory);
  }
  return host(pathToFileURL(directory));
}

const ltp = exec({
  label: "configure ltp",
  root: tree({
    "/": lib.seed,
    "/src": lib.source(sources.ltp, {
      patches: [host(new URL("../kernel/ltp/forkless-library.patch", import.meta.url))],
    }),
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
mv lib libs include runtest /out
mv testcases/kernel/syscalls /out/testcases/kernel
mv testcases/open_posix_testsuite /out/testcases`,
  ],
});

/** A suite's programs, and an index of its tests. */
function programs(suite: Suite): Artifact {
  const built = exec({
    label: suite,
    root: tree({
      "/": lib.seed,
      "/src": suite === "libc-test" ? libc_test() : ltp,
      "/build.sh": host(new URL("build.sh", import.meta.url)),
      "/wasm-compat.h": host(new URL("../kernel/ltp/wasm-compat.h", import.meta.url)),
    }),
    env: { ...lib.BUILD_ENV, LTP_CFLAGS: "-include /wasm-compat.h" },
    cwd: "/src",
    argv: ["sh", "/build.sh", suite, "/src", "/out"],
  });
  const index = exec({
    label: `index ${suite}`,
    root: tree({
      "/": lib.seed,
      "/suites": built,
      "/index.sh": host(new URL("index.sh", import.meta.url)),
    }),
    env: lib.BUILD_ENV,
    argv: ["sh", "-ec", `sh /index.sh ${suite} /suites >/out`],
  });
  return tree({ "/": built, [`/index/${suite}`]: index });
}

/** What the tests run in. native.nix makes the same system. */
export function system(suites: readonly Suite[], built?: string): Artifact {
  const directory = tree({});
  return merge(
    busybox(),
    tree({
      "/etc": host(new URL("etc/", import.meta.url)),
      "/dev": directory,
      "/proc": directory,
      "/root": directory,
      "/sys": directory,
      "/tmp": directory,
      "/run.sh": host(new URL("run.sh", import.meta.url)),
    }),
    ...suites.map((suite) =>
      tree({
        "/suites": built ? host(pathToFileURL(join(built, suite))) : programs(suite),
      }),
    ),
  );
}
