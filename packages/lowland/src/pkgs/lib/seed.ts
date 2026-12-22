// SPDX-License-Identifier: MIT

import { type Artifact, BUILD_CPUS, fetch, image } from "../../build/value.ts";

/**
 * The bootstrap seed: BusyBox, the LLVM toolchain with a musl and libc++
 * sysroot, apk, make, patch, xz and mkfs.erofs, as one EROFS image built once with
 * Nix. To supply it locally, run `nix build .#build-seed` in the repo
 * and put the resulting file in your store with
 * `await store.put(await openAsBlob("result"))` from Node's `node:fs`.
 * The file must match the pinned digest.
 */
export const seed: Artifact = image(
  fetch(
    "https://assets.low.land/build/seed/2bd657bd497bc50c112c9cedd7c994b6f53336542ffaaef969700344fc4ad0c7.erofs",
    "sha256-K9ZXvUl7xQwRLJzt18mUtvUzNlQv+q75aXADRPxK0Mc=",
  ),
);

/** The environment every build in this library starts from. */
export const BUILD_ENV: Readonly<Record<string, string>> = Object.freeze({
  PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  CORES: String(BUILD_CPUS),
  HOME: "/build",
  SOURCE_DATE_EPOCH: "0",
  TZ: "UTC",
  LC_ALL: "C",
});
