// SPDX-License-Identifier: MIT

import { type Artifact, exec, host, tree } from "../../src/build/index.ts";
import { lib, zlib } from "../../src/pkgs/index.ts";

// Only the tests need it, so it isn't in the collection.
const squashfs_tools = lib.pkg(() => ({
  name: "squashfs-tools",
  version: "4.7.4",
  src: tree({
    "/": lib.source({
      url: "https://github.com/plougher/squashfs-tools/releases/download/4.7.4/squashfs-tools-4.7.4.tar.gz",
      integrity: "sha256-kcSfmh7Zcq0AaIo4IiEZ4rr0m6dM9f2gVymnnX1Z0zU=",
    }),
    "/squashfs-tools/compat.h": host(new URL("./compat.h", import.meta.url)),
  }),
  buildDeps: [zlib()],
  build: `
    cd squashfs-tools
    sed -i 's/(void \\*) pthread_mutex_unlock/unlock_mutex/' *.c *.h
    make -j"$CORES" mksquashfs EXTRA_CFLAGS="-include compat.h" \\
      XZ_SUPPORT=0 LZO_SUPPORT=0 LZ4_SUPPORT=0 ZSTD_SUPPORT=0
    install -Dm755 mksquashfs "$out/usr/bin/mksquashfs"
  `,
}));

/** A squashfs image holding a tree: a root in a format that `lib` doesn't make. */
export const squashfs = (contents: Artifact) =>
  exec({
    label: "squashfs",
    root: tree({ "/": squashfs_tools().output, "/tree": contents }),
    env: lib.BUILD_ENV,
    argv: ["mksquashfs", "/tree", "/out", "-quiet", "-no-progress", "-all-root"],
  });
