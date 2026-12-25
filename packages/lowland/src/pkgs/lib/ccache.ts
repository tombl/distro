// SPDX-License-Identifier: MIT

import recipe from "../ccache/recipe.ts";
import type { Package } from "./pkg.ts";
import { BUILD_ENV } from "./seed.ts";

/**
 * A compiler cache for a package's `cache` option: `cache: lib.ccache()`.
 * It runs the build's `cc`, `c++` and `clang` through ccache and keeps the
 * results between builds, by package name unless an id is given. A changed
 * compiler, flag or header misses the cache, so outputs stay the same.
 * Compilers called by their full path aren't cached.
 */
export function ccache(id?: string) {
  return (
    name: string,
  ): {
    buildDeps: readonly Package[];
    env: Record<string, string>;
    caches: Record<string, string>;
  } => ({
    buildDeps: [recipe()],
    env: {
      PATH: `/usr/lib/ccache:${BUILD_ENV.PATH}`,
      CCACHE_DIR: "/cache/ccache",
      CCACHE_COMPILERCHECK: "/usr/libexec/ccache-compiler-id %compiler%",
      // Direct mode misses headers that appear where an earlier compile found none.
      CCACHE_NODIRECT: "1",
      CCACHE_MAXSIZE: "1G",
    },
    caches: { "/cache/ccache": id ?? name },
  });
}
