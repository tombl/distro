// SPDX-License-Identifier: MIT

import { type Artifact, download, exec, merge, tree } from "../../build/index.ts";
import { patch as gnu_patch } from "../patch/recipe.ts";
import { BUILD_ENV, busybox_files } from "./seed.ts";

/** An archive that upstream released, as in a recipe's `source.json`. */
export interface Pin {
  readonly version: string;
  readonly url: string;
  /** The archive's SHA-256, as for {@link download}. */
  readonly integrity: string;
}

/** Unpacks a release, without the one directory that most archives have at the top. */
export function source({ url, integrity }: Omit<Pin, "version">): Artifact {
  return exec({
    label: `unpack ${url.split("/").at(-1)}`,
    root: merge(busybox_files, tree({ "/archive": download(url, integrity) })),
    env: BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      `mkdir /tmp/unpacked
tar -xf /archive -C /tmp/unpacked
set -- /tmp/unpacked/*
if [ $# -eq 1 ] && [ -d "$1" ]; then mv "$1" /out; else mv /tmp/unpacked /out; fi`,
    ],
  });
}

/**
 * Applies patches in this order. `strip` is how many directories to remove
 * from the start of the names in them, as in `patch -p1`.
 */
export function patched(
  source: Artifact,
  patches: readonly Artifact[],
  { strip = 1 }: { readonly strip?: number } = {},
): Artifact {
  const files = patches.map((patch, i) => [`/patches/${`${i}`.padStart(3, "0")}`, patch] as const);
  return exec({
    label: "patch",
    root: merge(
      busybox_files,
      gnu_patch().files,
      tree({ ...Object.fromEntries(files), "/out": source }),
    ),
    env: BUILD_ENV,
    cwd: "/out",
    argv: [
      "sh",
      "-ec",
      `for file in /patches/*; do patch -p${strip} --no-backup-if-mismatch < "$file"; done`,
    ],
  });
}
