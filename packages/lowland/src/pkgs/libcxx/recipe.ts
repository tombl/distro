// SPDX-License-Identifier: MIT

import { select, tree } from "../../build/value.ts";
import muslLoader from "../musl-loader/recipe.ts";
import { pkg } from "../lib/pkg.ts";
import { seeds } from "../lib/seed.ts";

/**
 * The shared C++ library. A dynamically linked program and the libraries that
 * it loads must use one copy of it, to catch each other's exceptions.
 */
export default /* @__PURE__ */ pkg(() => ({
  name: "libcxx",
  version: "23.1.8",
  description: "Shared C++ standard library",
  license: "Apache-2.0 WITH LLVM-exception",
  runtimeDeps: [muslLoader()],
  output: tree({
    "/usr/lib/libc++.so.1": select(seeds.clang, "/usr/lib/libc++.so"),
    "/usr/lib/libc++abi.so.1": select(seeds.clang, "/usr/lib/libc++abi.so"),
  }),
}));
