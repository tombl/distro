// SPDX-License-Identifier: MIT

import { type Artifact, BUILD_CPUS, fetch, image } from "../../build/value.ts";
import { VERSION } from "../../version.ts";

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
    // Every release carries the seed its packages build on. The name has the start of
    // its hash, so a checkout with a newer pin than the last release finds
    // nothing there instead of the wrong bytes.
    `https://github.com/tombl/distro/releases/download/v${VERSION}/build-seed-2bd657bd497b.erofs`,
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
