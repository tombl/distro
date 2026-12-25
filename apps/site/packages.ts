// SPDX-License-Identifier: MIT
import { file, host, tree } from "../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../packages/lowland/src/pkgs/index.ts";
import { version } from "./version.ts";

/** The site itself, which an installed system boots from. Run `pnpm build:files` first. */
export const lowland_boot = pkgs.lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "lowland-boot",
  version,
  description: "Boot files for an installed system",
  license: "MIT",
  runtimeDeps: [busybox],
  output: tree({
    "/boot": host(new URL("build/installed", import.meta.url)),
    // apk applies protection rules at directory granularity when deciding
    // whether a package file is locally modified. Protect the boot tree so a
    // deployment upgrade writes an administrator-edited file as .apk-new
    // instead of replacing the installed site's customization.
    "/etc/apk/protected_paths.d/lowland-boot.list": file("+boot/\n"),
  }),
}));
