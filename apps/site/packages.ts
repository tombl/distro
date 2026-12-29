// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";
import { type Artifact, file, host, tree } from "lowland/build";
import * as pkgs from "lowland/pkgs";

const { dirname } = import.meta;

/** The built site, as an installed system serves it to itself. */
function boot_files() {
  const files: Record<string, Artifact> = {
    "/boot/boot.json": file('{ "installed": true }\n'),
  };
  // The service worker always comes from the network, and only a live system
  // starts from an image.
  const live = ["_headers", "boot.json", "service-worker.js", "static/rootfs-*"];
  for (const path of globSync("**/*.*", { cwd: `${dirname}/dist`, exclude: live }))
    files[`/boot/${path}`] = host(new URL(`dist/${path}`, import.meta.url));
  if (!files["/boot/index.html"]) throw new Error("build the site first, with `pnpm build`");
  return tree(files);
}

/** The site itself, which an installed system boots from. */
export const lowland_boot = pkgs.lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "lowland-boot",
  // Upgrades need a version that only grows.
  version: `0.${execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: dirname, encoding: "utf8" }).trim()}`,
  description: "Boot files for an installed system",
  license: "MIT",
  runtimeDeps: [busybox],
  output: tree({
    "/": boot_files(),
    // apk applies protection rules at directory granularity when deciding
    // whether a package file is locally modified. Protect the boot tree so a
    // deployment upgrade writes an administrator-edited file as .apk-new
    // instead of replacing the installed site's customization.
    "/etc/apk/protected_paths.d/lowland-boot.list": file("+boot/\n"),
  }),
}));
