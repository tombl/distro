// The bootstrap toolchain as recipes, built from the seed's Clang inside the
// guest. An experiment: nothing imports this.
import { exec, fetch, host, merge, select, tree } from "../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../packages/lowland/src/pkgs/index.ts";
import { BUILD_ENV } from "../../packages/lowland/src/pkgs/lib/seed.ts";
import { config_site, with_max_memory } from "../../packages/lowland/src/pkgs/lib/stdenv.ts";
import makePin from "../../packages/lowland/src/pkgs/make/source.json" with { type: "json" };
import zlibPin from "../../packages/lowland/src/pkgs/zlib/source.json" with { type: "json" };
const { lib } = pkgs;

const DL = "file:///var/tmp/llvm-in-guest/dl/";
const pin = (name: string, integrity: string) => ({ url: DL + name, integrity });

const HEADERS = "file:///nix/store/hrspca8051p6w83gjanjm5x4s3h7m5zr-linux-headers-0.0.0/include";

export const musl = lib.pkg(({ root = lib.stdenv() }) => ({
  root,
  name: "musl",
  version: "faecef08",
  src: lib.source(pin("musl.tar.gz", "sha256-dTQheti69bHIbNCYcxVAmXJEW7CkZrvniUMduJCrt6Y=")),
  // The seed's Clang has a config file that would add its own flags; Nix's has none.
  build: `
    printf 'ARCH=wasm32\\nprefix=/usr\\nsyslibdir=/usr/lib\\nCC=clang --no-default-config\\n' > config.mak
    time make -j"$CORES"
    make DESTDIR="$out" install-libs install-headers
  `,
}));

/** Ninja starts its commands with posix_spawn() already. */
export const ninja = lib.pkg(() => ({
  name: "ninja",
  version: "1.13.2",
  src: lib.source(pin("ninja.tar.gz", "sha256-l01rL07u+iViXTTaPLNr3Ovn+85A9MFqwINf0cDLrhc=")),
  build: `
    rm src/*.in.cc src/browse.cc src/*_test.cc src/*win32* src/*perftest.cc src/msvc* src/minidump* src/getopt.c src/hash_collision_bench.cc src/test.cc 2>/dev/null || true
    # inline.sh embeds browse.py, which needs fork().
    time ls src/*.cc | xargs -P "$CORES" -n 3 c++ -O2 -c
    c++ -o ninja *.o
    install -Dm755 ninja "$out/usr/bin/ninja"
  `,
}));

export const cmake = lib.pkg(() => ({
  name: "cmake",
  version: "4.1.2",
  src: lib.source(pin("cmake.tar.gz", "sha256-ZD8EGCt7oyOrMfUm94UTT7ecujGIqFIgbvBHP+4oKhU="), {
    patches: [host(new URL("./cmake-posix-spawn.patch", import.meta.url))],
  }),
  buildDeps: [ninja()],
  maxMemory: 1024 ** 3,
  cache: lib.ccache(),
  build: `
    time ./bootstrap --prefix=/usr --parallel="$CORES" --generator=Ninja -- \
      -DCMAKE_USE_OPENSSL=OFF -DBUILD_CursesDialog=OFF -DBUILD_TESTING=OFF \
      -DCMAKE_BUILD_TYPE=Release -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON
    time ninja -j"$CORES"
    DESTDIR="$out" ninja install
    rm -rf "$out/usr/doc"
  `,
}));

/**
 * What the toolchain needs of the monorepo. `lib.source(pin)` can't hold all of
 * it: its 185,000 entries and 1.9 GB are over a step's limits. See the report.
 */
const LLVM_ARCHIVE = pin("llvm.tar.gz", "sha256-TvkwxTIA11zgb0TV1MYPErJG1mloc966954UMTbMD3U=");
const subset = (dirs: string) =>
  exec({
    label: "llvm-source",
    root: merge(lib.install(pkgs.busybox(), pkgs.tar()), tree({ "/src.tar.gz": fetch(LLVM_ARCHIVE.url, LLVM_ARCHIVE.integrity) })),
    env: BUILD_ENV,
    // The guest's pages are 64 KiB and every file in RAM takes at least one, so
    // the tests can't be unpacked and then removed: they alone are over 4 GiB.
    argv: ["sh", "-ec", `
      mkdir /out; cd /out
      top=llvm-project-6b041328fe840f222095dc35aa759534d42ba24d
      tar -xzf /src.tar.gz --strip-components=1 --exclude='*/test' --exclude='*/unittests' --exclude='*/docs' $(for d in ${dirs}; do echo $top/$d; done)
      mkdir -p libcxx/test libcxxabi/test libunwind/test lld/docs; : > lld/docs/CMakeLists.txt`],
  });
/** The whole archive, to see where the build tool's limits bite. */
export const wholeSource = lib.source(LLVM_ARCHIVE);
export const runtimesSource = lib.patch(subset("llvm cmake runtimes compiler-rt libcxx libcxxabi libunwind libc third-party"), [
  host(new URL("./config-guess.patch", import.meta.url)),
]);
export const llvmSource = lib.patch(subset("llvm clang lld cmake third-party libunwind/include"), [
  host(new URL("../../bootstrap/by-name/clang/wasm-port.patch", import.meta.url)),
  host(new URL("./config-guess.patch", import.meta.url)),
]);

/** compiler-rt's builtins, libc++, libc++abi and libunwind, as bootstrap/by-name/llvm-runtimes builds them. */
export const runtimes = lib.pkg(({ src = runtimesSource, root = lib.stdenv(), libc = musl() }) => ({
  name: "llvm-runtimes",
  version: "22.1.8",
  src,
  root: merge(root, tree({ "/sysroot/include": merge(host(HEADERS), select(libc, "/usr/include")), "/sysroot/lib": select(libc, "/usr/lib") })),
  buildDeps: [cmake(), ninja(), pkgs.python3()],
  build: `
    b="--start-no-unused-arguments -mllvm -wasm-enable-sjlj -mllvm -wasm-enable-eh -mllvm -wasm-use-legacy-eh=false --end-no-unused-arguments"
    flags="--sysroot=/sysroot $b -ffile-prefix-map=$PWD=."
    t=wasm32-unknown-linux-musl
    time cmake -S runtimes -B build -G Ninja -DCMAKE_INSTALL_PREFIX=/usr "-DCMAKE_C_FLAGS=$flags" "-DCMAKE_CXX_FLAGS=$flags" \
      -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSROOT=/sysroot -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY \
      -DCMAKE_C_COMPILER=/usr/bin/clang -DCMAKE_CXX_COMPILER=/usr/bin/clang++ -DCMAKE_ASM_COMPILER=/usr/bin/clang \
      -DCMAKE_AR=/usr/bin/llvm-ar -DCMAKE_RANLIB=/usr/bin/llvm-ranlib \
      -DCMAKE_C_COMPILER_TARGET=$t -DCMAKE_CXX_COMPILER_TARGET=$t -DCMAKE_ASM_COMPILER_TARGET=$t -DCMAKE_ASM_FLAGS=-mexception-handling \
      -DCMAKE_BUILD_WITH_INSTALL_RPATH=OFF -DCMAKE_SKIP_BUILD_RPATH=ON -DCMAKE_SKIP_INSTALL_RPATH=ON \
      "-DLLVM_ENABLE_RUNTIMES=compiler-rt;libunwind;libcxx;libcxxabi" -DLLVM_DEFAULT_TARGET_TRIPLE=$t -DLLVM_BUILTIN_TARGETS=$t \
      -DLLVM_ENABLE_PER_TARGET_RUNTIME_DIR=ON -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_DOCS=OFF -DLLVM_BUILD_TOOLS=OFF -DLLVM_USE_LINKER=lld \
      -DCOMPILER_RT_BUILD_CTX_PROFILE=OFF -DCOMPILER_RT_BUILD_CRT=OFF -DCOMPILER_RT_DEFAULT_TARGET_ONLY=ON -DCOMPILER_RT_BUILD_LIBFUZZER=OFF \
      -DCOMPILER_RT_BUILD_MEMPROF=OFF -DCOMPILER_RT_BUILD_ORC=OFF -DCOMPILER_RT_BUILD_PROFILE=OFF -DCOMPILER_RT_BUILD_SANITIZERS=OFF -DCOMPILER_RT_BUILD_XRAY=OFF \
      -DLIBCXX_ENABLE_SHARED=OFF -DLIBCXX_HAS_MUSL_LIBC=ON -DLIBCXX_USE_COMPILER_RT=ON -DLIBCXXABI_ENABLE_SHARED=OFF -DLIBCXXABI_USE_COMPILER_RT=ON \
      -DLIBCXXABI_USE_LLVM_UNWINDER=ON -DLIBCXXABI_ENABLE_STATIC_UNWINDER=ON -DLIBCXXABI_STATICALLY_LINK_UNWINDER_IN_STATIC_LIBRARY=ON \
      -DLIBUNWIND_ENABLE_SHARED=OFF -DLIBUNWIND_HIDE_SYMBOLS=ON -DLIBUNWIND_USE_COMPILER_RT=ON
    export DESTDIR="$out"
    time cmake --build build --target install -j"$CORES"
  `,
}));

/** The machine LLVM builds in, for run.ts. */
export const llvmRoot = () =>
  merge(
    with_max_memory(lib.stdenv(), 4 * 1024 ** 3),
    lib.install(cmake(), ninja(), pkgs.python3()),
    tree({ "/etc/config.site": config_site, "/build": llvmSource }),
  );

/** The same tree from the host, trimmed there, for measurements that don't need the guest to unpack it. */
export const llvmRootFromHost = () =>
  merge(
    with_max_memory(lib.stdenv(), 4 * 1024 ** 3),
    lib.install(cmake(), ninja(), pkgs.python3()),
    tree({ "/etc/config.site": config_site, "/build": host("file:///var/tmp/llvm-in-guest/tree/src") }),
  );
export const runtimesFromHost = () => runtimes({ src: host("file:///var/tmp/llvm-in-guest/tree/src") });

/** Clang, LLD and llvm-ar, as bootstrap/by-name/clang configures them, through the build tool itself. */
export const clang = lib.pkg(({ src = llvmSource, cc = undefined as undefined | ReturnType<typeof merge> }) => ({
  name: "clang",
  version: "22.1.8",
  src,
  root: cc ? merge(lib.stdenv(), cc) : lib.stdenv(),
  buildDeps: [cmake(), ninja(), pkgs.python3()],
  maxMemory: 4 * 1024 ** 3,
  build: `
    mkdir /work; cp /build/.experiment/* /work/
    sh -e /work/configure-llvm.sh > /tmp/configure.log 2>&1 || { tail -50 /tmp/configure.log; exit 1; }
    cd /work/llvm
    # Watch how much of the machine's memory the objects take.
    while sleep 30; do grep MemFree /proc/meminfo; done & watch=$!
    time ninja -j"$CORES" clang lld llvm-ar
    kill $watch
    usr=$out/usr; mkdir -p $usr/bin $usr/lib/clang/22/lib
    cp bin/clang-22 $usr/bin/clang; cp bin/lld bin/llvm-ar $usr/bin/
    for l in clang++ cc c++; do ln -s clang $usr/bin/$l; done
    ln -s lld $usr/bin/wasm-ld
    for l in llvm-ranlib ar ranlib; do ln -s llvm-ar $usr/bin/$l; done
    cp -r lib/clang/22/include $usr/lib/clang/22/
  `,
}));
const experiment = tree({
  "/.experiment/configure-llvm.sh": host("file:///var/tmp/llvm-in-guest/configure-llvm.sh"),
  "/.experiment/cxa-thread-atexit.c": host(new URL("../../bootstrap/by-name/clang/cxa-thread-atexit.c", import.meta.url)),
});
export const clangFromSeed = () => clang({ src: merge(llvmSource, experiment) });

/** The standard environment, with the Clang that a guest built in place of the seed's. */
const NEW = "file:///var/tmp/llvm-in-guest/newbin/";
const newClang = merge(
  lib.stdenv(),
  tree({ "/usr/bin/clang": host(NEW + "clang-22"), "/usr/bin/lld": host(NEW + "lld"), "/usr/bin/llvm-ar": host(NEW + "llvm-ar") }),
);
export const musl2 = () => musl({ root: newClang });
export const runtimes2 = () => runtimes({ root: newClang, libc: musl2() });

const T = "wasm32-unknown-linux-musl";
const builtins = select(runtimes(), `/usr/lib/${T}/libclang_rt.builtins.a`);
/** A seed laid out as bootstrap/seed.nix's, of parts the guest built, but for the kernel's headers and Clang's config file. */
export const newSeed = merge(
  pkgs.busybox(),
  clangFromSeed(),
  tree({
    [`/usr/bin/${T}.cfg`]: select(lib.seed, `/usr/bin/${T}.cfg`),
    "/usr/include": merge(host(HEADERS), select(musl(), "/usr/include")),
    "/usr/include/c++": select(runtimes(), "/usr/include/c++"),
    "/usr/include/wasm32-linux-musl/c++": select(runtimes(), `/usr/include/${T}/c++`),
    "/usr/lib": merge(select(musl(), "/usr/lib"), select(runtimes(), `/usr/lib/${T}`)),
    ...Object.fromEntries([T, "wasm32", "wasm32-unknown"].map((d) => [`/usr/lib/clang/22/lib/${d}/libclang_rt.builtins.a`, builtins])),
  }),
);
/** GNU make and then zlib, from the new seed alone. */
export const zlibFromNewSeed = lib.pkg(() => ({
  name: "zlib", version: "1.3.1",
  src: lib.source(zlibPin),
  root: merge(newSeed, makeFromNewSeed().output),
  build: `./configure --prefix=/usr --static; make -j$CORES; make DESTDIR=$out install; ./example; cp /tmp/none /dev/null 2>/dev/null || true
    printf '#include <iostream>\\n#include <thread>\\nint main(){std::thread t([]{std::cout<<"threads\\\\n";});t.join();try{throw 1;}catch(int){std::cout<<"exceptions\\\\n";}}' > t.cc; c++ -O2 t.cc -o t; ./t`,
}));
const makeFromNewSeed = lib.pkg(() => ({
  name: "make", version: "4.4.1", src: lib.source(makePin), root: newSeed,
  build: `./configure --prefix=/usr --disable-nls --without-guile --disable-load --disable-dependency-tracking; sh ./build.sh; ./make DESTDIR="$out" install`,
}));
