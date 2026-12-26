// SPDX-License-Identifier: MIT

import { file } from "../../build/value.ts";
import { pkg } from "../lib/pkg.ts";
import { source } from "../lib/source.ts";
import PATCH from "./patch.ts";
import pin from "./source.json" with { type: "json" };

// ccache 3.7 is the last release that builds without CMake. /usr/lib/ccache
// has a link for each compiler: put it first on PATH and `cc` is cached.
export default /* @__PURE__ */ pkg(() => ({
  name: "ccache",
  version: pin.version,
  apk: { revision: 1 },
  description: "Compiler cache that makes repeated C and C++ builds fast",
  license: "GPL-3.0-or-later",
  src: source(pin, { patches: [file(PATCH)] }),
  // Only link compilers that exist: configure scripts take any gcc on PATH.
  build: `
    ./configure --prefix=/usr --with-bundled-zlib
    make -j"$CORES" ccache
    install -Dm755 ccache "$out/usr/bin/ccache"
    mkdir -p "$out/usr/lib/ccache" "$out/usr/libexec"
    for name in cc c++ clang clang++ gcc g++; do
      if command -v "$name" >/dev/null; then ln -s ../../bin/ccache "$out/usr/lib/ccache/$name"; fi
    done
    cat > "$out/usr/libexec/ccache-compiler-id" <<'EOF'
${COMPILER_ID}EOF
    chmod 755 "$out/usr/libexec/ccache-compiler-id"
  `,
}));

// Every file in an image has the same mtime, so ccache's default check could
// miss a changed compiler. Hash the compiler and the clang configuration files
// beside it, once per build: /tmp starts empty. ccache runs this for every
// compile, so the usual case only uses shell builtins.
const COMPILER_ID = String.raw`#!/bin/sh
set -e
id=/tmp/ccache-compiler-id$1
if [ ! -e "$id" ]; then
  mkdir -p "$(dirname "$id")"
  set -- "$1" "$(dirname "$(readlink -f "$1")")"/*.cfg
  [ -e "$2" ] || set -- "$1"
  sha256sum "$@" > "$id.$$"
  sha256sum < "$id.$$" > "$id.$$.sum"
  rm "$id.$$"
  mv "$id.$$.sum" "$id"
fi
read -r hash < "$id"
echo "$hash"
`;
