// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The programs that work without fork(). pg_dump, pg_basebackup and pg_upgrade
// don't yet, nor does replication, whose modules need libpq in the server.
const PARTS = [
  "include",
  "port",
  "common",
  "interfaces/libpq",
  "backend",
  "backend/snowball",
  "timezone",
  "fe_utils",
  "bin/initdb",
  "bin/pg_config",
  "bin/pg_ctl",
  "bin/pgbench",
  "bin/psql",
  "bin/scripts",
  "pl/plpgsql",
];

const PATCHES = [
  // What the branch needs on any platform.
  "pthread-include",
  "bootstrap-parse-state",
  "per-backend-variables",
  "thread-interrupts",
  "postmaster-variables",
  "encoding-modules-thread-safe",
  "no-bootstrap-debug-output",
  "custom-setting-storage",
  "thread-exit-cleanup",
  "shared-setting-defaults",
  "locale-checks",
  "replication-modules-thread-safe",
  "immediate-shutdown-lock-files",
  "shared-file-limit",
  "expression-dispatch-table",
  "startup-thread-recovery-state",
  // What it needs without fork(), mmap() and dlopen().
  "no-fork",
  "thread-stack-size",
  "static-modules",
  "pg-ctl-posix-spawn",
  "wasm-stack-depth",
].map((name) => host(new URL(`./patches/${name}.patch`, import.meta.url)));

// A prototype: PostgreSQL's processes share memory, which ours can't, so this
// is its developers' unfinished branch with a thread for each connection.
export default /* @__PURE__ */ lib.pkg(
  ({ busybox = pkgs.busybox(), bison = pkgs.bison(), flex = pkgs.flex(), perl = pkgs.perl() }) => ({
    name: "postgresql",
    version: pin.version,
    description: "SQL database server, a prototype with a thread for each connection",
    license: "PostgreSQL",
    src: lib.source(pin, { patches: PATCHES }),
    buildDeps: [bison, flex, perl],
    // pg_ctl and initdb start the server with /bin/sh.
    runtimeDeps: [busybox],
    outputs: { dev: true },
    cache: lib.ccache(),
    // The buffers and all sessions share one memory.
    maxMemory: 2 * 1024 ** 3,
    build: `
    ./configure --prefix=/usr --enable-static-modules --disable-rpath \
      --without-icu --without-readline --without-zlib
    make -j"$CORES" -C src/backend generated-headers
    for part in ${PARTS.join(" ")}; do
      make -j"$CORES" -C "src/$part" DESTDIR="$out" install
    done
    # Headers and libraries for programs that use the database.
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$dev/usr/"
    rm -r "$out/usr/lib/postgresql"
    mv "$out/usr/lib" "$dev/usr/"
    # The server looks for the directory, although its modules are linked in.
    mkdir -p "$out/usr/lib/postgresql"
  `,
  }),
);
