// SPDX-License-Identifier: MIT

import { file, host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import type { Package } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The release has no configure script, and making one takes Autoconf,
// Automake, Libtool and Perl. These are its answers for this platform: the
// system calls musl and the kernel have, and the two compression libraries.
const HAVE = [
  ...["COPY_FILE_RANGE", "FALLOCATE", "FSTATFS", "GETRANDOM", "GETRLIMIT", "GETTID"],
  ...["LGETXATTR", "LLISTXATTR", "LSETXATTR", "MEMRCHR", "POSIX_FADVISE", "PWRITEV"],
  ...["SENDFILE", "SYSCONF", "UTIMENSAT", "STRUCT_STAT_ST_ATIM"],
  ...["ENDIAN_H", "LINUX_FALLOC_H", "LINUX_FS_H", "LINUX_TYPES_H", "LINUX_XATTR_H"],
  ...["SYS_IOCTL_H", "SYS_RANDOM_H", "SYS_RESOURCE_H", "SYS_SENDFILE_H", "SYS_STATFS_H"],
  ...["SYS_SYSMACROS_H", "SYS_XATTR_H", "UNISTD_H"],
  ...["LIBLZMA", "ZLIB"],
];

const config = (lz4: boolean) => `
#define PACKAGE_VERSION "${pin.version}"
${HAVE.map((name) => `#define HAVE_${name} 1\n`).join("")}
${lz4 ? "#define LZ4_ENABLED 1\n#define LZ4HC_ENABLED 1" : ""}
`;

const makefile = (lz4: boolean) => `
CPPFLAGS = -D_GNU_SOURCE= -D_FILE_OFFSET_BITS=64 -DHAVE_CONFIG_H -DNDEBUG -I. -Iinclude -Ilib
CFLAGS = -O2 -Wall
# Left out: threads, and the compressors and backends for missing libraries.
omitted = lib/workqueue.c lib/compressor_%.c
library = $(filter-out $(omitted),$(wildcard lib/*.c)) \\
  lib/compressor_deflate.c lib/compressor_liblzma.c \\
  ${lz4 ? "lib/compressor_lz4.c lib/compressor_lz4hc.c" : ""} \\
  lib/backends/nbd.c lib/remotes/oci.c lib/remotes/docker_config.c
programs = mkfs.erofs dump.erofs fsck.erofs

all: $(programs)
liberofs.a: $(library:.c=.o)
	ar rcs $@ $^
$(programs): %.erofs: %/main.o liberofs.a
	cc -o $@ $^ -llzma -lz ${lz4 ? "-llz4" : ""}
install: all
	install -Dt "$(DESTDIR)/usr/bin" $(programs)
	install -Dm644 -t "$(DESTDIR)/usr/share/man/man1" $(programs:%=man/%.1)
`;

interface Overrides {
  /** Adds LZ4 compression, given liblz4. */
  lz4?: Package;
  xz?: Package;
  zlib?: Package;
}

export default /* @__PURE__ */ lib.pkg(
  ({ lz4, xz = pkgs.xz(), zlib = pkgs.zlib() }: Overrides) => ({
    name: "erofs-utils",
    version: pin.version,
    description: "Make, check and inspect EROFS filesystem images",
    // Most of its library is under either, but hashmap.c only under the GPL.
    license: "GPL-2.0-only AND MIT",
    src: tree({
      "/": lib.source(pin, {
        patches: [host(new URL("./patches/fragments-no-mmap.patch", import.meta.url))],
      }),
      "/config.h": file(config(lz4 !== undefined)),
      "/Makefile": file(makefile(lz4 !== undefined)),
    }),
    buildDeps: [xz, zlib, ...(lz4 ? [lz4] : [])],
    build: `
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
