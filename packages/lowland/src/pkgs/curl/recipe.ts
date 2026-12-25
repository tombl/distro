// SPDX-License-Identifier: MIT

import { busybox } from "../busybox/recipe.ts";
import { caCertificates } from "../ca-certificates/recipe.ts";
import { pkg, source } from "../lib/index.ts";
import { openssl } from "../openssl/recipe.ts";
import { pkgconf } from "../pkgconf/recipe.ts";
import { zlib } from "../zlib/recipe.ts";
import pin from "./source.json" with { type: "json" };

// Without a path of its own for certificates, curl uses OpenSSL's:
// /etc/ssl/cert.pem, from ca-certificates.
export const curl = pkg(() => ({
  name: "curl",
  version: pin.version,
  description: "Transfer files over HTTP and HTTPS",
  // The few ISC files stand in for functions that musl has.
  license: "curl",
  // wcurl is a shell script.
  dependencies: [busybox, caCertificates],
  source: source(pin),
  buildDependencies: [openssl, pkgconf, zlib],
  // noinst_LTLIBRARIES names copies of everything for curl's own tests.
  build: `
    ./configure --prefix=/ --disable-shared --enable-static \\
      --with-openssl --with-zlib --enable-http --enable-file \\
      --disable-threaded-resolver --disable-ares --disable-ldap --disable-ldaps \\
      --disable-manual --disable-docs --disable-ntlm \\
      --without-brotli --without-zstd --without-libpsl --without-libidn2 \\
      --without-nghttp2 --without-nghttp3 --without-ngtcp2 \\
      --without-libssh2 --without-libssh \\
      --without-ca-bundle --without-ca-path --without-ca-embed
    make -j$(nproc) noinst_LTLIBRARIES=
    make DESTDIR=/out noinst_LTLIBRARIES= install
  `,
}));
