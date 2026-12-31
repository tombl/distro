// SPDX-License-Identifier: MIT

import { type Artifact, file, merge, tree } from "../../build/value.ts";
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

# Settings are in /etc and state is in /var. Autoconf puts both under /usr.
test "$sysconfdir" != '\${prefix}/etc' || sysconfdir=/etc
test "$localstatedir" != '\${prefix}/var' || localstatedir=/var

# Programs are static unless a package links them with -pie, so a shared copy of
# each library would go unused. Programs speak English only, as in Alpine: the
# translations of coreutils alone are 6 MB.
: "\${enable_shared=no}" "\${enable_nls=no}"

# musl declares fork() and vfork() but has neither.
ac_cv_func_fork=no
ac_cv_func_vfork=no
ac_cv_func_fork_works=no
ac_cv_func_vfork_works=no
ac_cv_func_mmap_fixed_mapped=no
# dlopen() links in a static program too, where it always fails. A package that
# links with -pie overrides these.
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

/**
 * Makes programs linked in `root` declare this much memory at most, in place
 * of Clang's 256 MiB. A configuration file reaches builds that ignore LDFLAGS.
 * Its linker flags come after the command line's, and the last limit wins.
 */
export function with_max_memory(root: Artifact, bytes: number): Artifact {
  return merge(
    root,
    tree({
      "/usr/bin/wasm32-unknown-linux-musl.cfg": file(`$-Wl,--max-memory=${bytes}\n`),
    }),
  );
}
