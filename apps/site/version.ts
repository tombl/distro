// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";

/** The version of the packages built from this repository: upgrades need one that only grows. */
export const version =
  "0." +
  execFileSync("git", ["log", "-1", "--format=%ct"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
  }).trim();
