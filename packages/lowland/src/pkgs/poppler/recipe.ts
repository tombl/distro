// SPDX-License-Identifier: MIT

import { host, tree, union } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

/** What CMake finds. */
const FOUND = [
  ...["HAVE_FSEEKO", "HAVE_GMTIME_R", "HAVE_TIMEGM", "HAVE_LOCALTIME_R", "HAVE_STRTOK_R"],
  ...["HAVE_TCGETATTR", "ENABLE_LIBJPEG", "ENABLE_LIBPNG"],
];

export const src = /* @__PURE__ */ union(
  lib.source(pin),
  // CMake doesn't run in the build machine.
  tree({ "/GNUmakefile": host(new URL("./build.mk", import.meta.url)) }),
);

export const configure = `
    for file in config.h poppler/poppler-config.h; do
      cp $file.cmake $file
      for name in ${FOUND.join(" ")}; do
        sed -i "s/^#cmakedefine01 $name$/#define $name 1/" $file
      done
      sed -i -e 's/^#cmakedefine01 \\(.*\\)/#define \\1 0/' \\
        -e 's/^#cmakedefine \\(DEFAULT_SIGNATURE_BACKEND\\) .*/#define \\1 "None"/' -e '/^#cmakedefine /d' \\
        -e 's/\${POPPLER_VERSION}/${pin.version}/' -e 's/\${ICONV_CONST}//' \\
        -e 's|\${POPPLER_DATADIR}|/usr/share/poppler|' $file
    done
    echo "#define POPPLER_PRIVATE_EXPORT" >poppler_private_export.h
`;

// The commands, except pdftocairo, which needs Cairo, and pdfsig, which needs
// NSS or GPGME. Without OpenJPEG they skip JPEG 2000 images, and without
// Fontconfig they draw only fonts that are inside the document.
export default /* @__PURE__ */ lib.pkg(
  ({
    freetype = pkgs.freetype(),
    libjpegTurbo = pkgs.libjpegTurbo(),
    pkgconf = pkgs.pkgconf(),
  }) => ({
    name: "poppler",
    version: pin.version,
    description: "Commands that read, convert, split and join PDF files",
    license: "GPL-2.0-only OR GPL-3.0-only",
    src,
    buildDeps: [freetype, libjpegTurbo.dev, pkgconf],
    cache: lib.ccache(),
    // Two compilers at a time: some files take most of a gigabyte.
    build: `
    ${configure}
    make -j2
    for tool in pdf*; do
      install -Dm755 $tool "$out/usr/bin/$tool"
      install -Dm644 utils/$tool.1 "$out/usr/share/man/man1/$tool.1"
    done
  `,
  }),
);
