// SPDX-License-Identifier: MIT

import { type Artifact, BUILD_DATE, exec, tree } from "../../build/value.ts";
import e2fsprogs from "../e2fsprogs/recipe.ts";
import erofs_utils from "../erofs-utils/recipe.ts";
import { BUILD_ENV, shell } from "./seed.ts";

/** Options for {@link cpio} and the other filesystem images. */
export interface FilesystemOptions {
  /** A root with the packing tools on its PATH. Defaults to a package that has them. */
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
 * An uncompressed initramfs holding a tree: a newc cpio archive, for
 * `bootMachine` to boot from. The kernel starts `/init` in it. The same tree
 * gives the same bytes, with every file owned by root and dated 1980.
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

/** Options for {@link erofs}. */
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
 * root and dated 1980, and a zero filesystem UUID. To use a tree without
 * making an image file, attach its build result's `disk()` instead.
 */
export function erofs(contents: Artifact, options: ErofsOptions = {}): Artifact {
  const { compression } = options;
  return pack("erofs", options.root ?? erofs_utils().output, contents, [
    "mkfs.erofs",
    "--quiet",
    `-T${BUILD_DATE}`,
    "-U",
    "00000000-0000-0000-0000-000000000000",
    "--all-root",
    ...(compression ? COMPRESSION[compression] : []),
    "/out",
    ".",
  ]);
}

/** Options for {@link ext4}. */
export interface Ext4Options extends FilesystemOptions {
  /** The disk's capacity in bytes, a multiple of 1024: `64 * 1024 ** 2`. */
  readonly size: number;
}

/**
 * An ext4 image holding a tree, for a disk a machine can write to: read it
 * into writable block storage, or copy it to a file. The same tree gives the
 * same bytes, with every file owned by root and dated 1980, and a zero
 * filesystem UUID.
 */
export function ext4(contents: Artifact, { size, root }: Ext4Options): Artifact {
  if (!Number.isSafeInteger(size) || size <= 0 || size % 1024)
    throw new TypeError(`an ext4 image's size is a multiple of 1024 bytes, got ${size}`);
  // mke2fs replaces a seed of zeros with a random one.
  const seed = "6c6f776c-616e-6400-0000-000000000000";
  return pack("ext4", root ?? e2fsprogs().output, contents, [
    "mke2fs",
    "-q",
    "-t",
    "ext4",
    "-U",
    "00000000-0000-0000-0000-000000000000",
    "-E",
    `hash_seed=${seed}`,
    // Reserve no blocks for root.
    "-m",
    "0",
    "-d",
    ".",
    "/out",
    `${size / 1024}k`,
  ]);
}
