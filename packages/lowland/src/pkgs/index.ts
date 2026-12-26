// SPDX-License-Identifier: MIT

/**
 * Packages to build with `lowland/build`. Each is a function: call it for the
 * package, or with other packages to use in place of the ones it depends on.
 *
 * @module
 */

/** What the packages are made with, for making your own. */
export * as lib from "./lib/index.ts";
export { default as apkTools } from "./apk-tools/recipe.ts";
export { default as bash } from "./bash/recipe.ts";
export { default as btop } from "./btop/recipe.ts";
export { default as busybox } from "./busybox/recipe.ts";
export { default as bzip2 } from "./bzip2/recipe.ts";
export { default as caCertificates } from "./ca-certificates/recipe.ts";
export { default as ccache } from "./ccache/recipe.ts";
export { default as clang } from "./clang/recipe.ts";
export { default as coreutils } from "./coreutils/recipe.ts";
export { default as curl } from "./curl/recipe.ts";
export { default as diffutils } from "./diffutils/recipe.ts";
export { default as dropbear } from "./dropbear/recipe.ts";
export { default as e2fsprogs } from "./e2fsprogs/recipe.ts";
export { default as erofsUtils } from "./erofs-utils/recipe.ts";
export { default as file } from "./file/recipe.ts";
export { default as filesystem } from "./filesystem/recipe.ts";
export { default as findutils } from "./findutils/recipe.ts";
export { default as gawk } from "./gawk/recipe.ts";
export { default as git } from "./git/recipe.ts";
export { default as grep } from "./grep/recipe.ts";
export { default as jq } from "./jq/recipe.ts";
export { default as less } from "./less/recipe.ts";
export { default as lua } from "./lua/recipe.ts";
export { default as make } from "./make/recipe.ts";
export { default as ncurses } from "./ncurses/recipe.ts";
export { default as openssl } from "./openssl/recipe.ts";
export { default as patch } from "./patch/recipe.ts";
export { default as perl } from "./perl/recipe.ts";
export { default as pkgconf } from "./pkgconf/recipe.ts";
export { default as pythonView } from "./python-view/recipe.ts";
export { default as python3 } from "./python3/recipe.ts";
export { default as quickjs } from "./quickjs/recipe.ts";
export { default as readline } from "./readline/recipe.ts";
export { default as sed } from "./sed/recipe.ts";
export { default as socat } from "./socat/recipe.ts";
export { default as sqlite3 } from "./sqlite3/recipe.ts";
export { default as tar } from "./tar/recipe.ts";
export { default as utilLinux } from "./util-linux/recipe.ts";
export { default as view } from "./view/recipe.ts";
export { default as vim } from "./vim/recipe.ts";
export { default as xz } from "./xz/recipe.ts";
export { default as zlib } from "./zlib/recipe.ts";
export { default as zstd } from "./zstd/recipe.ts";
export { Package } from "./lib/pkg.ts";
