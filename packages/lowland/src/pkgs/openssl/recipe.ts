// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { caCertificates } from "../ca-certificates/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import { perl } from "../perl/recipe.ts";
import pin from "./source.json" with { type: "json" };

// linux-generic32 has no assembly. What is turned off can't work here:
// - shared, dso, dynamic-engine: there is no dynamic loading.
// - async: musl has no makecontext().
// - afalgeng: the kernel has no AF_ALG sockets.
// - secure-memory: needs mmap() and mlock(). Without it, OpenSSL keeps
//   secrets on the ordinary heap, which is never swapped here.
// HAVE_FORK=0 leaves out the OCSP responder's worker processes.
export const openssl = pkg(() => ({
  name: "openssl",
  version: pin.version,
  description: "TLS and cryptography library and command",
  license: "Apache-2.0",
  dependencies: [caCertificates],
  source: patched(source(pin), [
    file(new URL("./patches/speed-no-mlock-on-wasm.patch", import.meta.url)),
  ]),
  buildDependencies: [perl],
  build: `
    perl ./Configure linux-generic32 CC=cc AR=ar RANLIB=ranlib -DHAVE_FORK=0 \\
      --prefix=/ --libdir=lib --openssldir=/etc/ssl \\
      no-shared no-dso no-dynamic-engine no-async no-afalgeng no-secure-memory no-tests
    make -j$(nproc)
    make DESTDIR=/out install_sw install_ssldirs
  `,
}));
