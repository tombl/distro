// SPDX-License-Identifier: MIT

import { busybox_files, pkg } from "../lib/index.ts";

// Every build starts with this one, so it comes from Nix.
export const busybox = pkg(() => ({
  name: "busybox",
  version: "1.38.0",
  description: "Shell and common Unix commands in one small program",
  license: "GPL-2.0-only",
  files: busybox_files,
}));
