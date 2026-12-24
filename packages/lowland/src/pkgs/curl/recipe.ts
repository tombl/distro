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
    openssl = pkgs.openssl(),
    zlib = pkgs.zlib(),
    busybox = pkgs.busybox(),
    caCertificates = pkgs.caCertificates(),
  }) => ({
    name: "curl",
    version: pin.version,
    description: "Transfer files over HTTP and HTTPS",
    // The few ISC files stand in for functions that musl has.
    license: "curl",
    src: lib.source(pin),
    buildDeps: [pkgconf, openssl.dev, zlib],
    // wcurl is a shell script.
    runtimeDeps: [busybox, caCertificates],
    outputs: { dev: { runtimeDeps: [openssl.dev, zlib] } },
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr --disable-shared --enable-static \
      --with-openssl --with-zlib --enable-http --enable-file \
      --disable-threaded-resolver --disable-ares --disable-ldap --disable-ldaps \
      --disable-manual --disable-docs --disable-ntlm \
      --without-brotli --without-zstd --without-libpsl --without-libidn2 \
      --without-nghttp2 --without-nghttp3 --without-ngtcp2 \
      --without-libssh2 --without-libssh \
      --with-ca-bundle=/etc/ssl/cert.pem --without-ca-path --without-ca-embed
    # That variable names copies of everything for curl's own tests.
    make -j"$CORES" noinst_LTLIBRARIES=
    make DESTDIR="$out" noinst_LTLIBRARIES= install
    mkdir -p "$dev/usr/bin"
    mv "$out/usr/bin/curl-config" "$dev/usr/bin/"
    mv "$out/usr/include" "$out/usr/lib" "$out/usr/share" "$dev/usr/"
  `,
  }),
);
