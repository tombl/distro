// SPDX-License-Identifier: MIT

import { type Artifact, symlink, tree, union } from "../../build/value.ts";

/**
 * Everything is installed in /usr, and the other directories programs are
 * looked for in lead there. So a program has one path, and which package's
 * file is there is never a matter of the order in PATH.
 */
export const links: Artifact = /* @__PURE__ */ tree({
  "/bin": /* @__PURE__ */ symlink("usr/bin"),
  "/lib": /* @__PURE__ */ symlink("usr/lib"),
  "/sbin": /* @__PURE__ */ symlink("usr/bin"),
  "/usr/bin": /* @__PURE__ */ union(),
  "/usr/lib": /* @__PURE__ */ union(),
  "/usr/sbin": /* @__PURE__ */ symlink("bin"),
});
