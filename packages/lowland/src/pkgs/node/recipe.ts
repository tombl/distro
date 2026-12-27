// SPDX-License-Identifier: MIT

import { host, merge, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

const beside = (path: string) => host(new URL(`./${path}`, import.meta.url));

// One for each topic, applied in order. update.sh writes them, and src/.
const PATCHES = [
  "01-build",
  "02-uv",
  "03-v8-platform",
  "04-v8-memory",
  "05-v8-stack",
  "06-v8-builtins",
  "07-v8-wasm-builder",
  "08-v8-turbofan",
  "09-v8-flags",
  "10-build-link",
  "11-v8-types",
  "12-v8-wasm",
  "13-v8-regexp",
  "14-icu",
  "15-v8-threads",
  "16-v8-codegen",
  "17-v8-wasm-threads",
  "18-v8-wasm-batch",
];

// Files that Node doesn't have, at their path in its tree.
const FILES = [
  "deps/v8/src/builtins/cpp/README.md",
  "deps/v8/src/builtins/cpp/cpp-builtins.h",
  "deps/v8/src/builtins/cpp/hand-written-entries.h",
  "deps/v8/src/builtins/cpp/hand-written.cc",
  "deps/v8/src/builtins/cpp/prelude.h",
  "deps/v8/src/codegen/wasm-chunk.cc",
  "deps/v8/src/codegen/wasm-chunk.h",
  "deps/v8/src/compiler/turboshaft/cpp-emitter.cc",
  "deps/v8/src/compiler/turboshaft/cpp-emitter.h",
  "deps/v8/src/compiler/turboshaft/wasm-writer.cc",
  "deps/v8/src/compiler/turboshaft/wasm-writer.h",
  "deps/v8/src/execution/arm/wasm-host-call.h",
  "deps/v8/src/regexp/wasm/regexp-macro-assembler-wasm.cc",
  "deps/v8/src/regexp/wasm/regexp-macro-assembler-wasm.h",
  "deps/v8/src/wasm/wasm-chunk-loader.cc",
  "deps/v8/src/wasm/wasm-chunk-loader.h",
];

// Nothing here is built, and the whole source is more than a step can put out.
const UNUSED = [
  ...["openssl/openssl", "openssl/config", "LIEF", "crates", "zlib"].map(
    (name) => `*/deps/${name}`,
  ),
  ...["fixtures", "parallel", "sequential", "es-module", "wpt"].map((name) => `*/test/${name}`),
  ...["*/doc/api", "*/doc/changelogs"],
];

// V8 has no port to WebAssembly. During the build it generates its builtins and
// the bytecode interpreter as C++, which is compiled into Node. Once a function
// is hot, Turbofan writes it as a WebAssembly module, and tmap() loads that.
// Regular expressions, and WebAssembly inside of Node, are compiled the same way.
//
// The options are those of Node's own releases, except for:
//   --dest-os           gyp takes a compiler for WebAssembly to mean that this
//                       isn't Linux.
//   --prefix, --shared-openssl, --shared-zlib, --openssl-use-def-ca-store
//                       as in Alpine and Debian: we have these packages. Node's
//                       copies of the other libraries stay, since we have none
//                       or don't use them elsewhere.
//   --without-lief      `node --build-sea` uses it to add to ELF, Mach-O and PE
//                       programs. Ours are none of these.
//
// configure turns these off by itself:
//   ffi                 libffi has no WebAssembly port.
//   Maglev, Sparkplug   write machine code.
//   Temporal            is written in Rust, and there is no cargo package yet.
//
// WebAssembly inside of Node lacks what can't be done here. Programs that look
// for these take their other path:
//   WebAssembly.Suspending, WebAssembly.promising
//                       need a second stack to switch to.
//   memory.toResizableBuffer()
//                       needs a buffer that grows in place.
export default /* @__PURE__ */ lib.pkg(
  ({ openssl = pkgs.openssl(), zlib = pkgs.zlib(), python3 = pkgs.python3() }) => ({
    name: "node",
    version: pin.version,
    description: "JavaScript runtime, with npm",
    // Node's own is MIT. The rest are of what LICENSE lists and this includes:
    // V8, npm and its dependencies, HdrHistogram, ada, simdjson and SQLite.
    license:
      "MIT AND BSD-3-Clause AND BSD-2-Clause AND ISC AND Apache-2.0 AND Artistic-2.0 AND CC0-1.0 AND blessing",
    src: merge(
      lib.source(pin, {
        exclude: UNUSED,
        patches: PATCHES.map((name) => beside(`patches/${name}.patch`)),
      }),
      tree(Object.fromEntries(FILES.map((path) => [`/${path}`, beside(`src/${path}`)]))),
    ),
    buildDeps: [openssl.dev, zlib, python3],
    // OpenSSL's configuration and the certificates.
    runtimeDeps: [openssl],
    outputs: { dev: true },
    cache: lib.ccache(),
    maxMemory: 2 ** 31,
    env: {
      // configure looks for gcc.
      CC: "cc",
      CXX: "c++",
      // Without our -O2, which would come after Node's -O3.
      CFLAGS: "",
      // Abseil's headers give 88 warnings in every file of V8.
      CXXFLAGS: "-Wno-deprecated-attributes",
      // JavaScript's recursion uses more of the stack than a C program's.
      LDFLAGS: "-Wl,-z,stack-size=4194304",
    },
    build: `
    python3 ./configure.py --dest-os=linux --prefix=/usr \\
      --shared-openssl --shared-zlib --openssl-use-def-ca-store \\
      --without-lief
    make -j"$CORES" -C out BUILDTYPE=Release node
    # What "make install" runs once it has also built Node's own tests.
    python3 tools/install.py install --dest-dir "$out" --prefix /usr
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$dev/usr/"
  `,
  }),
);
