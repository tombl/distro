// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import { ncurses } from "../ncurses/recipe.ts";
import { readline } from "../readline/recipe.ts";
import pin from "./source.json" with { type: "json" };

// No write-ahead log and no mmap: the platform has no shared memory mappings.
const LIBRARY = [
  "-DSQLITE_OMIT_WAL=1",
  "-DSQLITE_MAX_MMAP_SIZE=0",
  "-DSQLITE_ENABLE_MATH_FUNCTIONS",
  "-DSQLITE_THREADSAFE=1",
];
// What Makefile.in adds for the command.
const SHELL = [
  "-DSQLITE_DQS=0",
  "-DSQLITE_ENABLE_FTS4",
  "-DSQLITE_ENABLE_RTREE",
  "-DSQLITE_ENABLE_EXPLAIN_COMMENTS",
  "-DSQLITE_ENABLE_UNKNOWN_SQL_FUNCTION",
  "-DSQLITE_ENABLE_STMTVTAB",
  "-DSQLITE_ENABLE_DBPAGE_VTAB",
  "-DSQLITE_ENABLE_DBSTAT_VTAB",
  "-DSQLITE_ENABLE_BYTECODE_VTAB",
  "-DSQLITE_ENABLE_OFFSET_SQL_FUNC",
  "-DSQLITE_ENABLE_PERCENTILE",
  "-DSQLITE_STRICT_SUBTYPE=1",
  "-DHAVE_READLINE=1",
];

// This does what the Makefile does. configure first builds a Tcl interpreter,
// which needs fork() to run anything.
export const sqlite3 = pkg(() => ({
  name: "sqlite3",
  version: pin.version,
  description: "SQL database engine and command-line shell",
  license: "blessing",
  // The terminal database, for readline.
  dependencies: [ncurses],
  replaces: ["busybox"],
  source: source(pin),
  buildDependencies: [ncurses, readline],
  // One compile at a time: the amalgamation alone takes most of the machine's
  // memory.
  build: `
    cc -O2 ${LIBRARY.join(" ")} -c sqlite3.c
    ar rcs libsqlite3.a sqlite3.o
    cc -O2 ${[...LIBRARY, ...SHELL].join(" ")} -o sqlite3 \\
      shell.c sqlite3.c -lreadline -lncursesw -lm
    install -Dm755 sqlite3 /out/bin/sqlite3
    install -Dm644 libsqlite3.a /out/lib/libsqlite3.a
    install -Dm644 sqlite3.h /out/include/sqlite3.h
    install -Dm644 sqlite3ext.h /out/include/sqlite3ext.h
    install -Dm644 sqlite3.1 /out/share/man/man1/sqlite3.1
    sed -i -e 's|@prefix@|/|' -e 's|@exec_prefix@|\${prefix}|' \\
      -e 's|@libdir@|\${exec_prefix}/lib|' -e 's|@includedir@|\${prefix}/include|' \\
      -e 's|@PACKAGE_VERSION@|${pin.version}|' -e 's|@LDFLAGS_[A-Z]*@||g' sqlite3.pc.in
    install -Dm644 sqlite3.pc.in /out/lib/pkgconfig/sqlite3.pc
  `,
}));
