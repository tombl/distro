// SPDX-License-Identifier: MIT

import { select, tree } from "../../build/value.ts";
import filesystem from "../filesystem/recipe.ts";
import { pkg } from "../lib/pkg.ts";
import { seeds } from "../lib/seed.ts";

/**
 * musl's shared libc, which is also the program that loads dynamically linked
 * programs. A package with such a program needs this one at run time.
 */
export default /* @__PURE__ */ pkg(() => ({
  name: "musl-loader",
  version: "1.2.6",
  description: "Loader of dynamically linked programs, and the C library that they share",
  license: "MIT",
  // Programs ask for it in /lib.
  runtimeDeps: [filesystem()],
  output: tree({ "/usr/lib/ld-musl-wasm32.so.1": select(seeds.clang, "/usr/lib/libc.so") }),
}));
