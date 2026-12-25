// SPDX-License-Identifier: MIT
// The packages that make a machine this site's: the live image and an
// installed system get the same ones. Run `pnpm build:guest` first.
import { readdirSync } from "node:fs";
import { file, host, tree } from "../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../packages/lowland/src/pkgs/index.ts";
import * as windows from "./src/windows/packages.ts";
import { version } from "./version.ts";

const { lib } = pkgs;
const source = (path: string) => host(new URL(path, import.meta.url));

export const lowland_workspace = lib.pkg(({ revision = 0 }) => ({
  name: "lowland-workspace",
  version,
  description: "The desktop this window is part of",
  license: "MIT",
  apk: { revision },
  runtimeDeps: [
    windows.workspace(),
    windows.open(),
    windows.edit(),
    windows.preview(),
    windows.files(),
    windows.processes(),
    windows.packages(),
    windows.pick(),
    windows.plot(),
  ],
  output: tree({
    "/init": source("init.sh"),
    "/etc/session": source("session"),
    "/etc/profile": source("profile"),
    "/usr/share/doc/lowland": source("build/docs"),
  }),
}));

/** The site itself, which an installed system serves. Run `pnpm build:boot` first. */
export const lowland_boot = lib.pkg(() => {
  // Only the hosted site has these, and the live system's image.
  const hosted = /^(_headers|move\.sh|service-worker\.js|rootfs[-.].*)$/;
  const names = readdirSync(new URL("dist", import.meta.url));
  return {
    name: "lowland-boot",
    version,
    description: "Boot files for an installed system",
    license: "MIT",
    // The page starts the workspace, which the first installed systems don't have.
    runtimeDeps: [pkgs.busybox(), lowland_workspace()],
    output: tree({
      ...Object.fromEntries(
        names
          .filter((name) => !hosted.test(name))
          .map((name) => [`/boot/${name}`, source(`dist/${name}`)]),
      ),
      "/boot/boot.json": source("boot.json"),
      // apk applies protection rules at directory granularity when deciding
      // whether a package file is locally modified. Protect the boot tree so a
      // deployment upgrade writes an administrator-edited file as .apk-new
      // instead of replacing the installed site's customization.
      "/etc/apk/protected_paths.d/lowland-boot.list": file("+boot/\n"),
    }),
  };
});
