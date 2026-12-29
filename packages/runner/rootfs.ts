// SPDX-License-Identifier: MIT
// The system that `pnpm runner` boots.
import { file, merge, tree } from "lowland/build";
import { apkTools, busybox, lib } from "lowland/pkgs";
import { readFileSync } from "node:fs";

export default lib.erofs(
  merge(
    lib.apk.install([busybox(), apkTools()]),
    tree({
      "/init": file(readFileSync(new URL("rootfs-init.sh", import.meta.url)), { mode: 0o755 }),
    }),
  ),
);
