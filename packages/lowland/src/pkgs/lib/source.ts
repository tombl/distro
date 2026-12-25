// SPDX-License-Identifier: MIT

import { type Artifact, exec, fetch, merge, tree, union } from "../../build/value.ts";
import gnu_patch from "../patch/recipe.ts";
import { BUILD_ENV, shell } from "./seed.ts";

/**
 * Unpacks a source archive. An archive with one top-level directory unpacks
 * that directory's contents, as most release tarballs need, without any hidden
 * files beside it, such as macOS's `._` files. BusyBox reads tar
 * archives compressed with gzip, bzip2, lzma or xz.
 */
export function unpack(archive: Artifact, options: { readonly root?: Artifact } = {}): Artifact {
  return exec({
    label: "unpack",
    root: union(options.root ?? shell, tree({ "/src.archive": archive })),
    env: BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      `mkdir /tmp/unpack
tar -xf /src.archive -C /tmp/unpack
set -- /tmp/unpack/*
if [ $# -eq 1 ] && [ -d "$1" ]; then mv "$1" /out; else mv /tmp/unpack /out; fi`,
    ],
  });
}

/**
 * Applies patches with GNU `patch`, in order. No patches is the source itself.
 * `strip` is how many leading directories to drop from the names in them, 1 by
 * default.
 */
export function patch(
  src: Artifact,
  patches: readonly Artifact[],
  options: { readonly root?: Artifact; readonly strip?: number } = {},
): Artifact {
  if (patches.length === 0) return src;
  const files: Record<string, Artifact> = {};
  for (const [i, file] of patches.entries()) files[`/patches/${String(i).padStart(3, "0")}`] = file;
  return exec({
    label: "patch",
    root: merge(options.root ?? merge(shell, gnu_patch()), tree({ ...files, "/out": src })),
    env: BUILD_ENV,
    cwd: "/out",
    argv: [
      "sh",
      "-ec",
      `for p in /patches/*; do echo "applying \${p##*/}"; patch -p${options.strip ?? 1} --no-backup-if-mismatch < "$p"; done`,
    ],
  });
}

/** An upstream source archive, pinned by its digest. */
export interface Pin {
  /** Where to download the archive. Any store holding its bytes supplies them first. */
  readonly url: string;
  /** The archive's Subresource Integrity string, such as `nix hash file` prints. */
  readonly integrity: string;
  /** The upstream version the archive is, for people and update tools. */
  readonly version?: string;
  /** How an update tool finds newer releases. */
  readonly update?: Readonly<Record<string, unknown>>;
}

/** Options for {@link source}. */
export interface SourceOptions {
  /** Patches applied with `patch -p1`, in order. */
  readonly patches?: readonly Artifact[];
  /** What unpacking and patching run on. Defaults to the seed's BusyBox, and GNU patch. */
  readonly root?: Artifact;
}

/**
 * A pinned archive, unpacked and patched: `unpack(fetch(url, integrity))`
 * then {@link patch}. Only the URL and integrity reach the build, and the
 * URL is only a fallback, so changing `version` or `update` rebuilds nothing.
 */
export function source(pin: Pin, options: SourceOptions = {}): Artifact {
  if (
    typeof pin !== "object" ||
    pin === null ||
    typeof pin.url !== "string" ||
    typeof pin.integrity !== "string"
  ) {
    throw new TypeError("source() takes a pin: { url, integrity }");
  }
  const root = options.root === undefined ? {} : { root: options.root };
  return patch(unpack(fetch(pin.url, pin.integrity), root), options.patches ?? [], root);
}
