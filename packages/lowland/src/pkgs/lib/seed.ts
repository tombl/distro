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
    "https://assets.low.land/build/seed/b4993064af116768f2c799d366e3a3edba889b9767e9c08839698fd368d566f0.erofs",
    "sha256-tJkwZK8RZ2jyx5nTZuOj7bqIm5dn6cCIOWmP02jVZvA=",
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
