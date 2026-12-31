// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import { pkg } from "../lib/pkg.ts";
import { make } from "./build.ts";

// BusyBox, whose shell runs the commands in a makefile, is itself built with
// make: keep it out of the build.
export default /* @__PURE__ */ pkg(({ busybox = pkgs.busybox() }) => {
  const { name, version, description, license, output } = make();
  return {
    name,
    version,
    description,
    license,
    output,
    runtimeDeps: [busybox],
    apk: { replaces: ["busybox"] },
  };
});
