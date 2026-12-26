// SPDX-License-Identifier: MIT

import { host, tree, union } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

/** The source, with a makefile for the machine, where CMake doesn't run. */
export const src = /* @__PURE__ */ union(
  /* @__PURE__ */ lib.source(pin),
  /* @__PURE__ */ tree({
    "/GNUmakefile": /* @__PURE__ */ host(new URL("./build.mk", import.meta.url)),
  }),
);

/** Answers what upstream's CMakeLists.txt finds out about the platform. */
export const configure = `
    number=$(echo ${pin.version} | awk -F. '{ printf "%d%03d%03d", $1, $2, $3 }')
    year=$(sed -n 's/^set(COPYRIGHT_YEAR "\\(.*\\)")/\\1/p' CMakeLists.txt)
    for file in jconfig jconfigint jversion; do
      sed -e 's/@JPEG_LIB_VERSION@/62/' -e 's/@VERSION@/${pin.version}/' \\
        -e "s/@LIBJPEG_TURBO_VERSION_NUMBER@/$number/" -e "s/@COPYRIGHT_YEAR@/$year/" \\
        -e 's/@BUILD@/0/' -e 's/@CMAKE_PROJECT_NAME@/libjpeg-turbo/' \\
        -e 's/@HIDDEN@/__attribute__((visibility("hidden")))/' \\
        -e 's/@INLINE@/__inline__ __attribute__((always_inline))/' \\
        -e 's/@THREAD_LOCAL@/__thread/' -e 's/@SIZE_T@/4/' -e 's/@SIMD_ARCHITECTURE@/NONE/' \\
        -e 's/^#cmakedefine \\([CD]_ARITH.*\\)/#define \\1/' \\
        -e 's/^#cmakedefine \\(HAVE_BUILTIN_CTZL\\)/#define \\1/' \\
        -e 's/^#cmakedefine \\([A-Z_]*\\).*/#undef \\1/' src/$file.h.in > $file.h
    done
`;

// The assembly is for other processors, so this is the C code.
export default /* @__PURE__ */ lib.pkg(({ zlib = pkgs.zlib() }) => ({
  name: "libjpeg-turbo",
  version: pin.version,
  description: "JPEG image library and commands",
  license: "IJG AND BSD-3-Clause AND Zlib",
  src,
  // TurboJPEG reads and writes PNG files.
  buildDeps: [zlib],
  outputs: { dev: { runtimeDeps: [zlib] } },
  cache: lib.ccache(),
  build: `
    ${configure}
    make -j"$CORES"
    for tool in cjpeg djpeg jpegtran tjbench rdjpgcom wrjpgcom; do
      install -Dm755 $tool "$out/usr/bin/$tool"
    done
    for page in doc/*.1; do install -Dm644 $page "$out/usr/share/man/man1/\${page##*/}"; done
    for header in jconfig.h src/jerror.h src/jmorecfg.h src/jpeglib.h src/turbojpeg.h; do
      install -Dm644 $header "$dev/usr/include/\${header##*/}"
    done
    install -Dm644 -t "$dev/usr/lib" libjpeg.a libturbojpeg.a
    mkdir -p "$dev/usr/lib/pkgconfig"
    for name in libjpeg libturbojpeg; do
      sed -e 's|@CMAKE_INSTALL_PREFIX@|/usr|' -e 's|@CMAKE_INSTALL_FULL_LIBDIR@|/usr/lib|' \\
        -e 's|@CMAKE_INSTALL_FULL_INCLUDEDIR@|/usr/include|' -e 's|@VERSION@|${pin.version}|' \\
        release/$name.pc.in > "$dev/usr/lib/pkgconfig/$name.pc"
    done
  `,
}));
