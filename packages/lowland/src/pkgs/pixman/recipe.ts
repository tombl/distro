// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

const [major, minor, micro] = pin.version.split(".");

// Until we have Meson, take its portable source list and leave out the
// architecture-specific SIMD backends.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "pixman",
  version: pin.version,
  description: "Composite and transform raster images",
  license: "MIT",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    cd pixman
    sed -e 's/@PIXMAN_VERSION_MAJOR@/${major}/g' \
        -e 's/@PIXMAN_VERSION_MINOR@/${minor}/g' \
        -e 's/@PIXMAN_VERSION_MICRO@/${micro}/g' pixman-version.h.in >pixman-version.h
    sources=$(sed -n '/^pixman_files = files(/,/^)/p' meson.build | cut -sd "'" -f2)
    make -j"$CORES" -f /dev/null CC=cc \
      CFLAGS="-I. -O2 -DPACKAGE=pixman -DSIZEOF_LONG=4 -DTLS=_Thread_local -DHAVE_BUILTIN_CLZ" \
      $(echo "$sources" | sed 's/[.]c$/.o/')
    mkdir -p "$out/usr/lib/pkgconfig" "$out/usr/include/pixman-1"
    ar rcs "$out/usr/lib/libpixman-1.a" *.o
    cp pixman.h pixman-version.h "$out/usr/include/pixman-1/"
    cat >"$out/usr/lib/pkgconfig/pixman-1.pc" <<'PC'
Name: Pixman
Description: Pixel manipulation library
Version: ${pin.version}
Libs: -lpixman-1 -lm
Cflags: -I/usr/include/pixman-1
PC
  `,
}));
