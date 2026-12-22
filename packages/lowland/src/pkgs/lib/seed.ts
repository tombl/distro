// SPDX-License-Identifier: MIT

import { BUILD_CPUS } from "../../build/config.ts";
import { type Artifact, fetch, image } from "../../build/value.ts";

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
    "https://assets.low.land/build/seed/405c3f5f5f3bea3df3040615405433f9e82aa295c618f6bc0fd4edd5cd2b12bc.erofs",
    "sha256-QFw/X1876j3zBAYVQFQz+egqopXGGPa8D9Tt1c0rErw=",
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
