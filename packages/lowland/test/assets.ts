// SPDX-License-Identifier: MIT

// Files that the image and command-line tests hand to `lowland` by path.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { system } from "../images.ts";
import { file, tree } from "../src/build/index.ts";
import { busybox, jq, lib } from "../src/pkgs/index.ts";
import { write } from "./build.ts";
import { squashfs } from "./squashfs/image.ts";

const resolver = lib.pkg(() => ({
  name: "lowland-test-resolver",
  version: "0",
  description: "Name a DNS server",
  license: "MIT",
  output: tree({ "/etc/resolv.conf": file("nameserver 203.0.113.53\n") }),
}));

/** A scratch directory removed when disposed. */
export async function scratch_directory() {
  const path = await mkdtemp(join(tmpdir(), "lowland-test-"));
  return {
    path,
    [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }),
  };
}

const scratch = await scratch_directory();
after(() => scratch[Symbol.asyncDispose]());
const directory = join(scratch.path, "packages");
await write(
  tree({
    "/busybox.apk": lib.apk(busybox()),
    "/jq.apk": lib.apk(jq()),
    "/resolver.apk": lib.apk(resolver()),
    "/unsigned-repository": lib.apk.repository([jq()]),
  }),
  directory,
);

/** A local BusyBox package with no dependencies, which creates /usr/bin. */
export const busybox_package = join(directory, "busybox.apk");

/** A local jq package with no dependencies. */
export const jq_package = join(directory, "jq.apk");

/** A local package that installs its own `/etc/resolv.conf`. */
export const resolver_package = join(directory, "resolver.apk");

/** A repository directory whose `wasm32/Packages.adb` index of jq is unsigned. */
export const unsigned_repository = join(directory, "unsigned-repository");

/** The canonical image shipped in this package. */
export const canonical_image = fileURLToPath(new URL("../assets/rootfs.erofs", import.meta.url));

/** Writes the canonical system into `scratch` as an ext4 image the test may change. */
export async function ext4_root(scratch: string) {
  const path = join(scratch, "root.ext4");
  await write(lib.ext4(system, { size: 64 * 1024 ** 2 }), path);
  return path;
}

/** Writes a read-only root into `scratch`, in a format the image builder does not produce. */
export async function squashfs_root(scratch: string) {
  const path = join(scratch, "root.squashfs");
  await write(squashfs(busybox()), path);
  return path;
}
