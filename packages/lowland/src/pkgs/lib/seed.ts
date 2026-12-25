// SPDX-License-Identifier: MIT

import {
  type Artifact,
  BUILD_CPUS,
  fetch,
  image,
  integrityDigest,
  select,
  symlink,
  tree,
} from "../../build/value.ts";
import { VERSION } from "../../version.ts";
import go_pin from "./go-seed.json" with { type: "json" };
import pin from "./seed.json" with { type: "json" };

/**
 * Every release carries the seeds its packages build on. The name has the start of
 * the seed's hash, so a checkout with a newer pin than the last release finds
 * nothing there instead of the wrong bytes.
 */
function release_seed(name: string, integrity: string): Artifact {
  const file = `${name}-${integrityDigest(integrity).slice(0, 12)}.erofs`;
  return image(
    fetch(`https://github.com/tombl/distro/releases/download/v${VERSION}/${file}`, integrity),
  );
}

/**
 * The bootstrap seed: Clang with a musl and libc++ sysroot, and BusyBox, as
 * one EROFS image built once with Nix. Every other tool is a recipe. To
 * supply the seed locally, run `nix build .#build-seed` in the repo and put
 * the resulting file in your store with
 * `await store.put(await openAsBlob("result"))` from Node's `node:fs`.
 * The file must match the pinned digest.
 */
export const seed: Artifact = release_seed("build-seed", pin.integrity);

/**
 * The Go compiler, its tools and the sources of the standard library, as one
 * EROFS image built with Nix (`nix build .#go-seed`). They run without the C
 * tools: see {@link go}.
 */
export const goSeed: Artifact = /* @__PURE__ */ release_seed("go-seed", go_pin.integrity);

/**
 * BusyBox alone, with the commands this library's own scripts run. A step on
 * it starts sooner than one on the whole {@link seed}, and a new compiler
 * leaves it cached.
 */
export const shell: Artifact = /* @__PURE__ */ tree({
  "/bin/busybox": /* @__PURE__ */ select(seed, "/bin/busybox"),
  .../* @__PURE__ */ Object.fromEntries(
    [
      ...["sh", "cp", "find", "mkdir", "mv", "rmdir", "sort"],
      // tar starts the decompressor an archive needs.
      ...["cpio", "tar", "bunzip2", "gunzip", "unlzma", "unxz"],
    ].map((name) => [`/bin/${name}`, symlink("busybox")]),
  ),
});

/** The environment every build in this library starts from. */
export const BUILD_ENV: Readonly<Record<string, string>> = Object.freeze({
  PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  CORES: String(BUILD_CPUS),
  HOME: "/build",
  SOURCE_DATE_EPOCH: "0",
  TZ: "UTC",
  LC_ALL: "C",
});
