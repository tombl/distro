// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Link the shell with zlib for compression and zip archives, and readline to
// edit what is typed. Skip configure, which bootstraps a Tcl interpreter whose
// exec needs fork().
export default /* @__PURE__ */ lib.pkg(
  ({ zlib = pkgs.zlib(), readline = pkgs.readline(), ncurses = pkgs.ncurses() }) => ({
    name: "sqlite3",
    version: pin.version,
    apk: { revision: 1 },
    description: "SQL database engine and command-line shell",
    // The second is readline's, which the shell contains.
    license: "blessing AND GPL-3.0-or-later",
    src: lib.source(pin),
    outputs: { dev: true },
    buildDeps: [zlib, readline],
    // The terminal database, for readline.
    runtimeDeps: [ncurses],
    cache: lib.ccache(),
    env: {
      CFLAGS: [
        "-O2 -DSQLITE_HAVE_ZLIB=1",
        // No write-ahead log and no mmap: the platform has no shared memory
        // mappings.
        "-DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0",
        // What configure enables, and Makefile.in adds for the shell. Left out
        // are DQS=0 and STRICT_SUBTYPE, which would also change how the
        // library treats a program's SQL.
        "-DSQLITE_ENABLE_FTS4 -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_RTREE",
        "-DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_PERCENTILE",
        "-DSQLITE_ENABLE_DBPAGE_VTAB -DSQLITE_ENABLE_DBSTAT_VTAB -DSQLITE_ENABLE_STMTVTAB",
        "-DSQLITE_ENABLE_BYTECODE_VTAB -DSQLITE_ENABLE_OFFSET_SQL_FUNC",
        "-DSQLITE_ENABLE_EXPLAIN_COMMENTS -DSQLITE_ENABLE_UNKNOWN_SQL_FUNCTION",
        // What both Alpine and Debian add, and programs have come to rely on.
        "-DSQLITE_ENABLE_COLUMN_METADATA -DSQLITE_ENABLE_FTS3_PARENTHESIS",
        "-DSQLITE_ENABLE_SESSION -DSQLITE_ENABLE_PREUPDATE_HOOK -DSQLITE_ENABLE_UNLOCK_NOTIFY",
        "-DSQLITE_SECURE_DELETE -DSQLITE_SOUNDEX -DSQLITE_USE_URI=1",
        "-DSQLITE_MAX_VARIABLE_NUMBER=250000",
      ].join(" "),
    },
    // One compile at a time: the amalgamation alone takes most of the
    // machine's 4 GiB.
    build: `
    cc $CFLAGS -c sqlite3.c -o sqlite3.o
    cc $CFLAGS -DHAVE_READLINE=1 -c shell.c -o shell.o
    ar rcs libsqlite3.a sqlite3.o
    cc -o sqlite3 shell.o sqlite3.o -lz -lreadline -lncursesw -lm
    install -Dm755 sqlite3 "$out/usr/bin/sqlite3"
    install -Dm644 libsqlite3.a "$dev/usr/lib/libsqlite3.a"
    install -Dm644 sqlite3.h "$dev/usr/include/sqlite3.h"
    install -Dm644 sqlite3ext.h "$dev/usr/include/sqlite3ext.h"
    install -Dm644 sqlite3.1 "$out/usr/share/man/man1/sqlite3.1"
    sed -i -e 's|@prefix@|/usr|' -e 's|@exec_prefix@|/usr|' -e 's|@libdir@|/usr/lib|' \
      -e 's|@includedir@|/usr/include|' -e 's|@PACKAGE_VERSION@|${pin.version}|' \
      -e 's|@LDFLAGS_MATH@|-lm|' -e 's|@LDFLAGS_[A-Z]*@||g' sqlite3.pc.in
    install -Dm644 sqlite3.pc.in "$dev/usr/lib/pkgconfig/sqlite3.pc"
  `,
  }),
);
