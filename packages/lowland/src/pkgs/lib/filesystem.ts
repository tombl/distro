// SPDX-License-Identifier: MIT

import { type Artifact, exec, tree } from "../../build/value.ts";
import erofs_utils from "../erofs-utils/recipe.ts";
import { BUILD_ENV, shell } from "./seed.ts";

export interface FilesystemOptions {
  /** A root with the packing tools on its PATH. Defaults to BusyBox or erofs-utils. */
  readonly root?: Artifact;
}

const pack = (label: string, root: Artifact, contents: Artifact, argv: readonly string[]) =>
  exec({
    label,
    root: tree({ "/": root, "/tree": contents }),
    env: BUILD_ENV,
    cwd: "/tree",
    argv,
  });

/**
 * An uncompressed initramfs holding a tree: a newc cpio archive for
 * `bootMachine`'s `initramfs`. The kernel starts `/init` in it. The same tree
 * gives the same bytes, with every file owned by root and dated 1970.
 */
export function cpio(contents: Artifact, options: FilesystemOptions = {}): Artifact {
  // The kernel needs a directory before its entries, which sorting ensures.
  return pack("cpio", options.root ?? shell, contents, [
    "sh",
    "-o",
    "pipefail",
    "-ec",
    `find . -print0 | sort -z |
  cpio -0 -o -H newc -R 0:0 --renumber-inodes --ignore-devno -F /out`,
  ]);
}

export interface ErofsOptions extends FilesystemOptions {
  /**
   * Compress files with Deflate or LZMA. LZMA images are smaller and slower to
   * read. Defaults to none.
   */
  readonly compression?: "deflate" | "lzma";
}

// The kernel cannot read LZ4. mkfs.erofs's own cluster size compresses worse.
const COMPRESSION = {
  deflate: ["-zdeflate,level=9", "-C65536", "-Eztailpacking"],
  lzma: ["-zlzma", "-C65536", "-Eztailpacking"],
};

/**
 * An EROFS image holding a tree, to distribute or attach with
 * `blockDevice`. The same tree gives the same bytes, with every file owned by
 * root and dated 1970, and a zero filesystem UUID. To use a tree without
 * making an image file, attach its build result's `disk()` instead.
 */
export function erofs(contents: Artifact, options: ErofsOptions = {}): Artifact {
  const { compression } = options;
  return pack("erofs", options.root ?? erofs_utils().output, contents, [
    "mkfs.erofs",
    "--quiet",
    "-T0",
    "-U",
    "00000000-0000-0000-0000-000000000000",
    "--all-root",
    ...(compression ? COMPRESSION[compression] : []),
    "/out",
    ".",
  ]);
}
