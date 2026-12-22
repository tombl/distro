// SPDX-License-Identifier: MIT

import { type Artifact, file, merge, select, tree } from "../../build/value.ts";
import { make } from "../make/build.ts";
import { seed } from "./seed.ts";

/**
 * What packages build on unless they set `root`: the {@link seed}'s compiler
 * and shell, and GNU make. Anything else a build runs goes in its `buildDeps`.
 */
export function stdenv(): Artifact {
  return merge(seed, make().output);
}

export const CONFIG_SITE = "/etc/config.site";

/**
 * Answers for every Autoconf `configure`, which reads the file named by
 * `$CONFIG_SITE`. Probes run for real in the build machine, so this only has
 * what they get wrong, and defaults that `configure`'s own arguments and the
 * recipe's `env` override.
 */
export const config_site = /* @__PURE__ */ file(`# config.guess has no name for this machine.
test -n "$build_alias" || build_alias=wasm32-unknown-linux-musl

# Gettext and Libtool look for ld, a name under which LLD links ELF.
: "\${LD=wasm-ld}"

# Autoconf adds -g, which would put debugging information in every program.
: "\${CFLAGS=-O2}" "\${CXXFLAGS=-O2}"

# musl declares fork() and vfork() but has neither.
ac_cv_func_fork=no
ac_cv_func_vfork=no
ac_cv_func_fork_works=no
ac_cv_func_vfork_works=no
ac_cv_func_mmap_fixed_mapped=no
# dlopen() links, and always fails.
ac_cv_func_dlopen=no
ac_cv_search_dlopen=no
ac_cv_lib_dl_dlopen=no
# So does sigaltstack().
ac_cv_func_sigaltstack=no

# Gnulib times strcasestr() and stops it with alarm(). musl's takes quadratic
# time, and a signal waits for a system call, so the test runs for half an hour.
gl_cv_func_strcasestr_linear=no

# Gnulib compares the inode numbers readdir() and stat() give for the build
# directory. An overlay takes them from two counters, so they rarely match.
gl_cv_struct_dirent_d_ino=yes
`);

const CLANG_CONFIG = "/usr/bin/wasm32-unknown-linux-musl.cfg";

/**
 * Makes programs linked in `root` declare this much memory at most, in place
 * of the platform's 256 MiB. Clang adds its configuration file's linker flags
 * after the command line's, and the last limit wins, so it can't be an LDFLAG.
 */
export function with_max_memory(root: Artifact, bytes: number): Artifact {
  const base = "/etc/clang/platform.cfg";
  return merge(
    root,
    tree({
      [base]: select(root, CLANG_CONFIG),
      [CLANG_CONFIG]: file(`@${base}\n$-Wl,--max-memory=${bytes}\n`),
    }),
  );
}
