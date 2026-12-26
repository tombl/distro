// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The commands curl and wcurl. The static library, its headers and curl-config
// are in `dev`, with the libraries they need.
//
// libcurl trusts the system's certificates, from ca-certificates. pkg-config
// finds OpenSSL and zlib, and lists them in libcurl's own metadata.
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    perl = pkgs.perl(),
    openssl = pkgs.openssl(),
    zlib = pkgs.zlib(),
    busybox = pkgs.busybox(),
    caCertificates = pkgs.caCertificates(),
  }) => ({
    name: "curl",
    version: pin.version,
    apk: { revision: 1 },
    description: "Transfer files over HTTP and HTTPS",
    // The few ISC files stand in for functions that musl has.
    license: "curl",
    src: lib.source(pin),
    // Perl writes the manual page, and the one that `curl --manual` prints.
    buildDeps: [pkgconf, perl, openssl.dev, zlib],
    // wcurl is a shell script.
    runtimeDeps: [busybox, caCertificates],
    outputs: { dev: { runtimeDeps: [openssl.dev, zlib] } },
    cache: lib.ccache(),
    // configure stops unless it finds libpsl or is told to do without. The
    // certificates are one file, so there is no directory of them.
    build: `
    ./configure --prefix=/usr --with-openssl --without-libpsl \
      --with-ca-bundle=/etc/ssl/cert.pem --without-ca-path
    # That variable names copies of everything for curl's own tests.
    make -j"$CORES" noinst_LTLIBRARIES=
    make DESTDIR="$out" noinst_LTLIBRARIES= install
    mkdir -p "$dev/usr/bin"
    mv "$out/usr/bin/curl-config" "$dev/usr/bin/"
    mv "$out/usr/include" "$out/usr/lib" "$out/usr/share" "$dev/usr/"
    # The commands' own manual pages.
    install -Dm644 -t "$out/usr/share/man/man1" "$dev"/usr/share/man/man1/*curl.1
    rm "$dev"/usr/share/man/man1/*curl.1
  `,
  }),
);
