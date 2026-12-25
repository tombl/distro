// SPDX-License-Identifier: MIT

import { host, merge, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import cython from "./cython.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

const patch = (name: string) => host(new URL(`./patches/${name}.patch`, import.meta.url));

// Python can't load extension modules, so this package is another python3.13
// with NumPy's linked in, which replaces python3's. The linear algebra is
// NumPy's own copy of LAPACK, translated to C. There is no BLAS.
//
// WebAssembly has no floating-point status flags, so 1.0 / 0.0 gives inf
// without NumPy's usual warning, and np.errstate() can't make it an error.
export default /* @__PURE__ */ lib.pkg(
  ({
    python3 = pkgs.python3(),
    ninja = pkgs.ninja(),
    zlib = pkgs.zlib(),
    bzip2 = pkgs.bzip2(),
    xz = pkgs.xz(),
    sqlite3 = pkgs.sqlite3(),
    readline = pkgs.readline(),
    ncurses = pkgs.ncurses(),
    openssl = pkgs.openssl(),
  }) => ({
    name: "numpy",
    version: pin.version,
    description: "Arrays, linear algebra, Fourier transforms and random numbers for Python",
    // From pyproject.toml.
    license: "BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0",
    src: merge(
      lib.source(pin, {
        patches: [patch("madvise"), patch("float-status"), patch("method-signatures")],
      }),
      tree({ "/cython": lib.source(cython) }),
    ),
    // After python3 and ninja, what python3 itself links with.
    buildDeps: [
      ...[python3, ninja],
      ...[zlib, bzip2.dev, xz, sqlite3.dev, readline, ncurses.dev, openssl.dev],
    ],
    runtimeDeps: [python3],
    apk: { replaces: ["python3"] },
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    build: `
    mkdir /tmp/bin
    printf '#!/bin/sh\\nexec python3 /build/cython/cython.py "$@"\\n' > /tmp/bin/cython
    chmod +x /tmp/bin/cython
    export PATH="/tmp/bin:$PATH"
    meson() { python3 vendored-meson/meson/meson.py "$@"; }
    # Meson checks Cython by linking a shared library, and only a cross build
    # can skip that.
    cat > cross.ini <<'END'
[binaries]
c = 'cc'
cpp = 'c++'
ar = 'ar'
cython = 'cython'
[built-in options]
c_args = ['-msimd128']
cpp_args = ['-msimd128']
[properties]
skip_sanity_check = true
needs_exe_wrapper = false
longdouble_format = 'IEEE_QUAD_LE'
[host_machine]
system = 'linux'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
END
    meson setup _build --cross-file=cross.ini --prefix=/usr --buildtype=release \\
      -Dallow-noblas=true -Dblas=none -Dlapack=none

    # mtrand has its own copy of these functions, with other integer types.
    # Shared libraries would keep them apart.
    grep -ohE 'random_[a-z0-9_]+ *\\(' numpy/_core/include/numpy/random/distributions.h \\
      numpy/random/src/distributions/distributions.c | tr -d ' (' | sort -u |
      sed 's/.*/#define & mtrand_&/' > mtrand.h
    # Meson can only make extension modules as shared libraries. Compile their
    # objects, for a program, and link them below. The rest are for tests.
    cd _build
    sed -i 's/ -fPIC / /g; s,-DNP_RANDOM_LEGACY=1,& -include /build/mtrand.h,' build.ninja
    ninja -t targets all | sed -n 's/\\.o: .*/.o/p' |
      grep -vE '/(_simd|lib_simd|lib_umath_tests|_[a-z_]*_tests)\\.' > objects
    xargs ninja -j"$CORES" < objects

    # Modules share sources. The linker takes the first copy it finds in an
    # archive, so each directory becomes one.
    echo '#include <Python.h>' > main.c
    : > calls
    for dir in $(sed 's,/[^/]*$,,' objects | sort -u); do
      ar rcs "$(echo "$dir" | tr / _).a" "$dir"/*.o
      case $dir in *.so.p)
        module=\${dir%%.*}
        init=PyInit_\${module##*/}
        echo "PyMODINIT_FUNC $init(void);" >> main.c
        echo "PyImport_AppendInittab(\\"$(echo "$module" | tr / .)\\", $init);" >> calls
      esac
    done
    { echo 'int main(int argc, char **argv) {'; cat calls
      echo 'return Py_BytesMain(argc, argv); }'; } >> main.c
    config=$(echo /usr/lib/python3.13/config-3.13*)
    libs=$(make -s -f "$config/Makefile" --eval 'libs: ; @echo $(MODLIBS) $(LIBS) $(SYSLIBS)' libs |
      sed "s,Modules/[^ ]*/,$config/,g")
    mkdir -p "$out/usr/bin"
    c++ -O2 -I/usr/include/python3.13 -x c main.c -x none -o "$out/usr/bin/python3.13" \\
      ./*.a "$config/libpython3.13.a" $libs
    cd ..

    meson install -C _build --destdir "$out" --no-rebuild --tags python-runtime

    # What pip reads. Without a RECORD, it leaves the package alone.
    info="$out/usr/lib/python3.13/site-packages/numpy-${pin.version}.dist-info"
    for file in $(sed -n 's/^License-File: //p' PKG-INFO); do
      install -Dm644 "$file" "$info/licenses/$file"
    done
    install -m644 PKG-INFO "$info/METADATA"
    echo lowland > "$info/INSTALLER"
    printf '[array_api]\\nnumpy = numpy\\n' > "$info/entry_points.txt"
  `,
  }),
);
