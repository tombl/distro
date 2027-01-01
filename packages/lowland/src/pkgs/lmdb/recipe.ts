// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

/**
 * LMDB allows one process at a time to open a database on Lowland.
 * A second process gets MDB_ENV_BUSY. Threads can share an environment.
 *
 * A transaction keeps each page it reads until it ends. A full scan needs
 * memory for the database plus overhead, or fails with ENOMEM. Reading a
 * 206 MiB database took 244 MiB in a guest. This applies to mdb_dump,
 * incremental dumps and mdb_copy -c. Plain mdb_copy uses a 1 MiB buffer.
 *
 * Prefer a plain copy for backups. LMDB 1.0.2 incremental dumps can mistake
 * bytes in a freed multi-page value for a page header and miss later changes.
 */
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "lmdb",
  version: pin.version,
  description: "Embedded key-value store with transactions",
  license: "OLDAP-2.8",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/no-page-cache.patch", import.meta.url)),
      host(new URL("./patches/incremental-dump-end.patch", import.meta.url)),
      host(new URL("./patches/load-mapaddr.patch", import.meta.url)),
      host(new URL("./patches/dump-txnid.patch", import.meta.url)),
      host(new URL("./patches/no-mmap.patch", import.meta.url)),
    ],
  }),
  outputs: { dev: true },
  cache: lib.ccache(),
  // MDB_VL32 stores 64-bit sizes, so databases can move to and from 64-bit
  // machines, and grow past 4 GiB. It changes the API's types, and MDB_NO_MMAP
  // leaves out encryption: the header has to say so too.
  build: `
    cd libraries/liblmdb
    sed -i 's/^#ifndef _LMDB_H_$/#define MDB_VL32 1\\n#define MDB_NO_MMAP 1\\n&/' lmdb.h
    grep -q '^#define MDB_NO_MMAP 1' lmdb.h
    programs="mdb_stat mdb_copy mdb_dump mdb_load mdb_drop"
    make -j"$CORES" CC=cc OPT=-O2 CPPFLAGS="-DMDB_VL32 -DMDB_NO_MMAP" prefix=/usr \
      liblmdb.a $programs lmdb.pc
    for program in $programs; do
      install -Dm755 $program "$out/usr/bin/$program"
      install -Dm644 $program.1 "$out/usr/share/man/man1/$program.1"
    done
    install -Dm644 liblmdb.a "$dev/usr/lib/liblmdb.a"
    install -Dm644 lmdb.pc "$dev/usr/lib/pkgconfig/lmdb.pc"
    install -Dm644 lmdb.h "$dev/usr/include/lmdb.h"
  `,
}));
