// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// All of perl's own modules, with the compiled ones linked into the program:
// there is no dynamic loading, so modules from CPAN have to be pure Perl.
// The manual is in `doc`. The headers and archives in `dev` are for linking
// another perl with more modules.
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "perl",
  version: pin.version,
  license: "Artistic-1.0-Perl OR GPL-1.0-or-later",
  apk: { description: "Practical Extraction and Report Language" },
  src: lib.source(pin, { patches: [host(new URL("./patches/fork.patch", import.meta.url))] }),
  // system(), backticks and pipes run /bin/sh.
  runtimeDeps: [busybox],
  outputs: { dev: true, doc: true },
  cache: lib.ccache(),
  // d_fork: Configure only finds a fork() in libc, and the patch adds perl's own.
  build: `
    ./Configure -des -Dprefix=/usr -Darchname=wasm32-linux \
      -Dcc=cc -Dld=cc -Dar=ar -Dranlib=ranlib -Doptimize=-O2 -Accflags=-D_GNU_SOURCE \
      -Duse64bitint -Uusedl -Uusenm -Dd_fork=define \
      -Dprocselfexe='"/proc/self/exe"' \
      -Dmyhostname=lowland -Dmydomain=.local \
      -Dcf_by=lowland -Dcf_email=root@localhost -Dperladmin=root@localhost
    make -j"$CORES"
    make DESTDIR="$out" install.perl
    lib=usr/lib/perl5/${pin.version}
    arch=$lib/wasm32-linux-64int
    ln -sf perl "$out/usr/bin/perl${pin.version}"
    mkdir -p "$doc/$lib" "$dev/$arch"
    # perl prints explanations of its errors from perldiag.
    mv "$out/$lib/pod" "$doc/$lib/"
    mkdir "$out/$lib/pod"
    mv "$doc/$lib/pod/perldiag.pod" "$out/$lib/pod/"
    mv "$out/$arch/CORE" "$dev/$arch/"
    cd "$out"
    find usr -name '*.a' -o -name extralibs.ld | while read -r file; do
      mkdir -p "$dev/\${file%/*}"
      mv "$file" "$dev/$file"
    done
  `,
}));
