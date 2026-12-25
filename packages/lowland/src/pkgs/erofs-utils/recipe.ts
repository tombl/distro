// SPDX-License-Identifier: MIT

import { file, merge, tree } from "../../build/index.ts";
import { pkg, source } from "../lib/index.ts";
import { xz } from "../xz/recipe.ts";
import { zlib } from "../zlib/recipe.ts";
import pin from "./source.json" with { type: "json" };

// Its source has no configure script, and making one takes Autoconf, Automake,
// Libtool and Perl. These are its answers for this platform: the functions and
// headers that musl and the kernel have, and the two compression libraries.
const HAVE = [
  ...["COPY_FILE_RANGE", "FALLOCATE", "FSTATFS", "GETLINE", "GETRANDOM", "GETRLIMIT", "GETTID"],
  ...["LGETXATTR", "LLISTXATTR", "LSETXATTR", "MEMRCHR", "POSIX_FADVISE", "PWRITEV"],
  ...["SENDFILE", "STRSEP", "SYSCONF", "UTIMENSAT", "STRUCT_STAT_ST_ATIM"],
  ...["ENDIAN_H", "LINUX_FALLOC_H", "LINUX_FS_H", "LINUX_TYPES_H", "LINUX_XATTR_H"],
  ...["SYS_IOCTL_H", "SYS_RANDOM_H", "SYS_RESOURCE_H", "SYS_SENDFILE_H", "SYS_STATFS_H"],
  ...["SYS_SYSMACROS_H", "SYS_UIO_H", "SYS_XATTR_H", "UNISTD_H"],
  ...["LIBLZMA", "ZLIB"],
];

const CONFIG = `
#define PACKAGE_VERSION "1.9.4"
#define EROFS_MAX_BLOCK_SIZE 4096
${HAVE.map((name) => `#define HAVE_${name} 1\n`).join("")}`;

const MAKEFILE = `
CPPFLAGS = -D_GNU_SOURCE= -D_FILE_OFFSET_BITS=64 -DHAVE_CONFIG_H -I. -Iinclude -Ilib
CFLAGS = -O2 -Wall
# Left out: threads, and the compressors and backends for missing libraries.
omitted = lib/workqueue.c lib/windows_compat.c lib/compressor_%.c
library = $(filter-out $(omitted),$(wildcard lib/*.c)) \\
  lib/compressor_deflate.c lib/compressor_liblzma.c lib/deltas/dm_persistent.c \\
  lib/backends/nbd.c lib/remotes/oci.c lib/remotes/docker_config.c
programs = mkfs.erofs dump.erofs fsck.erofs

all: $(programs)
liberofs.a: $(library:.c=.o)
	ar rcs $@ $^
$(programs): %.erofs: %/main.o liberofs.a
	cc -o $@ $^ -llzma -lz
install: all
	install -Dt "$(DESTDIR)/bin" $(programs)
	install -Dm644 -t "$(DESTDIR)/share/man/man1" $(programs:%=man/%.1)
`;

export const erofsUtils = pkg(() => ({
  name: "erofs-utils",
  version: pin.version,
  description: "Make, check and inspect EROFS filesystem images",
  // Most of its library is under either, but hashmap.c only under the GPL.
  license: "GPL-2.0-only AND MIT",
  source: merge(source(pin), tree({ "/config.h": file(CONFIG), "/Makefile": file(MAKEFILE) })),
  buildDependencies: [xz, zlib],
  build: `
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
