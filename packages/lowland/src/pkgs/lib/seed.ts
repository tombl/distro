// SPDX-License-Identifier: MIT

import { type Artifact, download, image } from "../../build/index.ts";
import pins from "./seed.json" with { type: "json" };

// What the first package is built with. Nix makes these two, and everything
// else comes from recipes.
const seed_image = ({ url, integrity }: { url: string; integrity: string }) =>
  image(download(url, integrity));
/** Clang, with musl and libc++. */
export const clang_files: Artifact = seed_image(pins.clang);
/** BusyBox. */
export const busybox_files: Artifact = seed_image(pins.busybox);

/** The environment of every build. */
export const BUILD_ENV: Readonly<Record<string, string>> = {
  PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  HOME: "/build",
  CONFIG_SITE: "/etc/config.site",
  SOURCE_DATE_EPOCH: "0",
  TZ: "UTC",
  LC_ALL: "C",
};
