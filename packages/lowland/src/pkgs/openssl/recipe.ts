// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The static libraries, headers and pkg-config files are in `dev`. The rest is
// the openssl command, its configuration, and three Perl scripts that nothing
// here runs, so Perl is only a build dependency. `openssl rehash` does what one
// of them, c_rehash, does.
//
// linux-generic32 has no assembly. What is turned off can't work here:
// - shared, dso, dynamic-engine: there is no dynamic loading.
// - async: musl has no makecontext().
// - afalgeng: the kernel has no AF_ALG sockets.
// - secure-memory: needs mmap() and mlock(). Without it, OpenSSL keeps
//   secrets on the ordinary heap, which is never swapped here.
// The default seeding also reads /dev/random on kernels before 4.8, and notes
// that in shared memory, which processes don't have here.
// HAVE_FORK=0 leaves out the OCSP responder's worker processes.
export default /* @__PURE__ */ lib.pkg(
  ({ perl = pkgs.perl(), caCertificates = pkgs.caCertificates() }) => ({
    name: "openssl",
    version: pin.version,
    description: "TLS and cryptography library and command",
    license: "Apache-2.0",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/speed-no-mlock-on-wasm.patch", import.meta.url))],
    }),
    buildDeps: [perl],
    runtimeDeps: [caCertificates],
    outputs: { dev: true },
    cache: lib.ccache(),
    build: `
    perl ./Configure linux-generic32 CC=cc AR=ar RANLIB=ranlib -DHAVE_FORK=0 \
      --prefix=/usr --libdir=lib --openssldir=/etc/ssl \
      no-shared no-dso no-dynamic-engine no-async no-afalgeng no-secure-memory no-tests \
      --with-rand-seed=getrandom
    make -j"$CORES"
    make DESTDIR="$out" install_sw install_ssldirs
    mkdir -p "$dev/usr"
    mv "$out/usr/lib" "$out/usr/include" "$dev/usr/"
  `,
  }),
);
