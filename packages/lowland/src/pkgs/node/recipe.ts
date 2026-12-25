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
  "04-v8-builtins",
  "05-v8-turbofan",
  "06-v8-flags",
  "07-build-link",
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
  "deps/v8/src/heap/base/asm/wasm32/push_registers.cc",
];

// Nothing here is built, and the whole source is more than a step can put out.
const UNUSED = [
  ...["openssl/openssl", "openssl/config", "icu-small", "LIEF", "crates", "zlib"].map(
    (name) => `*/deps/${name}`,
  ),
  // The build of V8 reads test/torque.
  ...["mjsunit", "unittests", "webkit", "inspector", "message"].map(
    (name) => `*/deps/v8/test/${name}`,
  ),
  ...["fixtures", "parallel", "sequential", "es-module", "wpt"].map((name) => `*/test/${name}`),
  ...["*/doc/api", "*/doc/changelogs"],
];

export const src = /* @__PURE__ */ merge(
  /* @__PURE__ */ lib.source(pin, {
    exclude: UNUSED,
    patches: /* @__PURE__ */ PATCHES.map((name) => beside(`patches/${name}.patch`)),
  }),
  /* @__PURE__ */ tree(
    /* @__PURE__ */ Object.fromEntries(FILES.map((path) => [`/${path}`, beside(`src/${path}`)])),
  ),
);

// V8 has no WebAssembly port. During the build it generates its builtins and
// the bytecode interpreter as C++, which is compiled into Node. Once a function
// is hot, Turbofan writes it as a WebAssembly module, and tmap() loads that.
//
// Left out: Intl, whose data is large; the inspector, amaro, ffi and LIEF;
// and WebAssembly inside of Node, with what needs it, such as fetch().
//
// gyp takes a compiler for WebAssembly to mean that this isn't Linux.
export const CONFIGURE = `
    python3 ./configure.py --dest-os=linux --prefix=/usr --fully-static \\
      --shared-openssl --shared-zlib --openssl-use-def-ca-store \\
      --without-intl --without-inspector --without-amaro --without-ffi --without-lief \\
      --without-node-snapshot --without-node-code-cache \\
      --v8-disable-maglev --v8-disable-temporal-support --v8-disable-object-print \\
      -Dv8_postmortem_support=0
`;

export const ENV = {
  // configure looks for gcc.
  CC: "cc",
  CXX: "c++",
  // JavaScript's recursion uses more of the stack than a C program's.
  LDFLAGS: "-Wl,-z,stack-size=4194304",
};

export default /* @__PURE__ */ lib.pkg(
  ({ openssl = pkgs.openssl(), zlib = pkgs.zlib(), python3 = pkgs.python3() }) => ({
    name: "node",
    version: pin.version,
    description: "Run JavaScript programs, with npm",
    // Node's own is MIT. The rest are of what LICENSE lists and this includes:
    // V8, npm and its dependencies, HdrHistogram, ada, simdjson and SQLite.
    license:
      "MIT AND BSD-3-Clause AND BSD-2-Clause AND ISC AND Apache-2.0 AND Artistic-2.0 AND CC0-1.0 AND blessing",
    src,
    buildDeps: [openssl.dev, zlib, python3],
    runtimeDeps: [openssl],
    cache: lib.ccache(),
    maxMemory: 2 ** 31,
    env: ENV,
    build: `${CONFIGURE}
    make -j"$CORES" -C out BUILDTYPE=Release node
    make install DESTDIR="$out"
  `,
  }),
);
