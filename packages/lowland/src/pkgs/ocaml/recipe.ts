// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The bytecode compiler, runtime and toplevel. OCaml has no native backend for
// wasm. There is no dynamic loading, so a program that uses a library with C
// parts, such as unix, is linked with `ocamlc -custom`, which needs the clang
// package.
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "ocaml",
  version: pin.version,
  description: "Functional language with static types: its bytecode compiler and toplevel",
  license: "LGPL-2.1-only WITH OCaml-LGPL-linking-exception",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/no-mmap-fork.patch", import.meta.url)),
      host(new URL("./patches/custom-runtime.patch", import.meta.url)),
    ],
  }),
  // Sys.command and Unix.open_process run /bin/sh.
  runtimeDeps: [busybox],
  maxMemory: 1024 ** 3,
  // ac_cv_func_shmat=no leaves out support for the AFL fuzzer, which forks.
  //
  // Many build scripts run `ocaml unix.cma script.ml`, which loads the C parts
  // of unix. So that this works, the toplevel is linked again for a runtime
  // that has the C parts of the standard libraries, and the libraries no longer
  // ask for shared ones. expunge hides the modules the toplevel includes until a
  // script loads them.
  build: `
    ./configure --prefix=/usr --mandir=/usr/share/man \
      --disable-shared --disable-native-compiler \
      --disable-debug-runtime --disable-instrumented-runtime \
      --disable-installing-source-artifacts --disable-ocamldoc --disable-ocamltest \
      ac_cv_func_shmat=no
    make -j"$CORES"
    make DESTDIR="$out" install

    # The runtime has to run from where it will be installed.
    cp -r "$out/usr" /
    for library in unix/unix:unixbyt threads/threads:threads str/str:camlstrbyt; do
      file=/usr/lib/ocaml/\${library%:*}.cma
      ocamlc -a -custom -noautolink -cclib "-l\${library#*:}" -o library.cma "$file"
      cp library.cma "$file"
      cp library.cma "$out$file"
    done
    libraries="-I +unix -I +threads -I +str unix.cma threads.cma str.cma"
    runtime=/usr/lib/ocaml/ocamlrun-toplevel
    ocamlc -make-runtime -o "$runtime" $libraries
    ocamlc -use-runtime "$runtime" -noautolink -linkall -o ocaml.tmp \
      -I +compiler-libs ocamlcommon.cma ocamlbytecomp.cma $libraries \
      ocamltoplevel.cma topstart.cmo
    modules=$(cd /usr/lib/ocaml && ls *.cmi | sed 's/\\.cmi$//')
    /usr/lib/ocaml/expunge ocaml.tmp "$out/usr/bin/ocaml" \
      $modules outcometree topprinters topdirs toploop
    cp "$runtime" "$out$runtime"
  `,
}));
