// SPDX-License-Identifier: MIT

import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { suiteAssets } from "../../../scripts/test-assets.ts";

const directory = await suiteAssets("image");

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

/** A read-only root in a format the image builder does not produce. */
export const squashfs_root = join(directory, "rootfs.squashfs");

/** Copies the writable ext4 test system into `scratch`. */
export async function ext4_root(scratch: string) {
  const path = join(scratch, "root.ext4");
  await copyFile(join(directory, "canonical.ext4"), path);
  await chmod(path, 0o644);
  return path;
}

/** A scratch directory removed when disposed. */
export async function scratch_directory() {
  const path = await mkdtemp(join(tmpdir(), "lowland-test-"));
  return {
    path,
    [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }),
  };
}
