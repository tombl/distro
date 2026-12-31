// SPDX-License-Identifier: MIT

import {
  type Artifact,
  BUILD_CPUS,
  BUILD_DATE,
  fetch,
  image,
  integrity_digest,
  select,
  symlink,
  tree,
  union,
} from "../../build/value.ts";
import manifest from "../../../package.json" with { type: "json" };
import { links } from "../filesystem/links.ts";
import pins from "./seed.json" with { type: "json" };

/**
 * Every release carries the seeds its packages build on. The name has the start of
 * the seed's hash, so a checkout with a newer pin than the last release finds
 * nothing there instead of the wrong bytes.
 */
function release_seed(name: string, integrity: string): Artifact {
  const file = `${name}-${integrity_digest(integrity).slice(0, 12)}.erofs`;
  return image(
    fetch(
      `https://github.com/tombl/distro/releases/download/v${manifest.version}/${file}`,
      integrity,
    ),
  );
}

/**
 * Separate images so changing one leaves builds that only need the others cached.
 * The common {@link seed} has BusyBox and Clang. Go programs also use Go.
 */
export const seeds = {
  busybox: /* @__PURE__ */ release_seed("busybox-seed", pins.busybox),
  clang: /* @__PURE__ */ release_seed("clang-seed", pins.clang),
  /** Go tools and standard library sources from tombl/go at 175788642cec. */
  go: /* @__PURE__ */ release_seed("go-seed", pins.go),
};

/**
 * The bootstrap seed: Clang with a musl and libc++ sysroot, and BusyBox, built
 * once with Nix. Every other tool is a recipe. To supply the seed locally, run
 * `nix build .#build-seed` and `node packages/lowland/ci/packages.ts seed result`
 * in the repo. The images must match the pinned digests. They go in
 * diskStore()'s default directory.
 */
export const seed: Artifact = /* @__PURE__ */ union(seeds.clang, seeds.busybox, links);

/**
 * BusyBox alone, with the commands this library's own scripts run. A step on
 * it starts sooner than one on the whole {@link seed}, and a new compiler
 * leaves it cached.
 */
export const shell: Artifact = /* @__PURE__ */ tree({
  "/": links,
  "/usr/bin/busybox": /* @__PURE__ */ select(seeds.busybox, "/usr/bin/busybox"),
  .../* @__PURE__ */ Object.fromEntries(
    [
      "sh",
      "cp",
      "find",
      "mkdir",
      "mv",
      "rmdir",
      "sort",
      // tar starts the decompressor an archive needs.
      "cpio",
      "tar",
      "bunzip2",
      "gunzip",
      "unlzma",
      "unxz",
    ].map((name) => [`/usr/bin/${name}`, symlink("busybox")]),
  ),
});

/** The environment every build in this library starts from. */
export const BUILD_ENV: Readonly<Record<string, string>> = Object.freeze({
  PATH: "/usr/local/bin:/usr/bin",
  CORES: String(BUILD_CPUS),
  HOME: "/build",
  SOURCE_DATE_EPOCH: String(BUILD_DATE),
  TZ: "UTC",
  LC_ALL: "C",
});
