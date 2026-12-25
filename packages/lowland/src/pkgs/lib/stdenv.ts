// SPDX-License-Identifier: MIT

import { type Artifact, file, merge, tree } from "../../build/index.ts";
import { make } from "../make/recipe.ts";
import { busybox_files, clang_files } from "./seed.ts";

/**
 * Answers for every Autoconf `configure`. They are only for tests that go
 * wrong: the others run in the machine, where programs also run later.
 */
const CONFIG_SITE = `# config.guess doesn't know this machine.
test -n "$build_alias" || build_alias=wasm32-unknown-linux-musl

# Gettext and Libtool look for ld, a name under which LLD links ELF.
: "\${LD=wasm-ld}"

# Autoconf would add -g, for debugging information in every program.
: "\${CFLAGS=-O2}" "\${CXXFLAGS=-O2}"

# musl declares these, but they always fail.
ac_cv_func_fork=no
ac_cv_func_vfork=no
ac_cv_func_fork_works=no
ac_cv_func_vfork_works=no
ac_cv_func_mmap_fixed_mapped=no
ac_cv_func_dlopen=no
ac_cv_search_dlopen=no
ac_cv_lib_dl_dlopen=no
ac_cv_func_sigaltstack=no

# Gnulib stops a slow strcasestr() with alarm(). musl's is slow, and a signal
# doesn't interrupt a loop, so the test would run for half an hour.
gl_cv_func_strcasestr_linear=no

# Gnulib compares the inode numbers of readdir() and stat() in the build's
# directory. An overlay counts them separately.
gl_cv_struct_dirent_d_ino=yes
`;

/** What packages are built with, unless they say otherwise: Clang, BusyBox and GNU make. */
export function stdenv(): Artifact {
  return merge(clang_files, busybox_files, make().files);
}

/** The settings of Autoconf and Clang for every build. */
export function settings(max_memory?: number): Artifact {
  // Packages are installed in /, but Clang searches /usr. A $ marks options for
  // the linker.
  const clang = ["-idirafter /include", "$-L/lib"];
  if (max_memory !== undefined) clang.push(`$-Wl,--max-memory=${max_memory}`);
  return tree({
    "/etc/config.site": file(CONFIG_SITE),
    "/usr/bin/wasm32-unknown-linux-musl.cfg": file(`${clang.join("\n")}\n`),
  });
}
