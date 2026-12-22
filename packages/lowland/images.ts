// SPDX-License-Identifier: MIT

// The images the package ships in assets/. `pnpm build:images` writes them.

import { file, host, merge, symlink, tree } from "./src/build/index.ts";
import * as pkgs from "./src/pkgs/index.ts";

const { lib } = pkgs;

const key = tree({
  "/etc/apk/keys/site.rsa.pub": host(new URL("../../apps/site/keys/site.rsa.pub", import.meta.url)),
});

// The kernel writes the nameserver from ip= there.
const resolver = tree({ "/etc/resolv.conf": symlink("../proc/net/pnp") });

/** The least userspace that can install everything else from the public repository. */
export const system = merge(
  lib.apk.install([pkgs.busybox(), pkgs.apkTools(), pkgs.caCertificates()]),
  key,
  resolver,
  tree({ "/etc/apk/repositories": file("http://assets.low.land/apk/wasm32/Packages.adb\n") }),
);

/** assets/rootfs.erofs, which `rootImage()` attaches. */
export const rootfs = lib.erofs(system, { compression: "deflate" });

/**
 * assets/builder.erofs. Only `buildImage()` boots it, to run
 * lowland-build-image, so it holds just the tools that script uses.
 */
export const builder = lib.erofs(
  merge(
    lib.apk.install([
      pkgs.busybox(),
      pkgs.apkTools(),
      pkgs.caCertificates(),
      pkgs.e2fsprogs(),
      pkgs.erofsUtils(),
    ]),
    key,
    resolver,
    tree({
      "/usr/sbin/lowland-build-image": host(new URL("./build-image.sh", import.meta.url)),
    }),
  ),
  { compression: "deflate" },
);
