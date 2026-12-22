# clang and wasm-ld as guest programs: the same fork and version as the build
# toolchain, built for wasm32-unknown-linux-musl with only the WebAssembly
# backend. The guest gets a self-contained C/C++ toolchain under /usr: the
# drivers, the resource directory with compiler-rt builtins, and the sysroot's
# musl and libc++. Compiles default to the platform's code generation flags
# through a clang config file beside the driver.
{
  callPackage,
  lib,
  pkgs,
  stdenv,
  platform,
  llvm-toolchain-unwrapped,
  llvm-runtimes,
  sysroot,
  busybox,
  vm-test,
}:

let
  inherit (llvm-toolchain-unwrapped) version;
  llvmMajorVersion = lib.versions.major version;
  native = llvm-toolchain-unwrapped;

  # The guest's default target configuration, found by clang next to its own
  # executable. It mirrors the SDK's, minus the build-machine sysroot: the
  # guest's sysroot is its own root.
  clangConfig = pkgs.writeText "${platform.targetTriple}.cfg" ''
    ${toString platform.compilerFlags}
    -B/usr/libexec/clang
  '';

  # The platform's linker flags are defaults, and wasm-ld takes the last value
  # of an option, so they go before the caller's. A clang config file cannot do
  # that: it places `$-Wl,` options after the command line, and plain `-Wl,`
  # ones count as inputs, so even `clang -v` would link. The `-B` above makes
  # clang run this instead.
  wasmLd = pkgs.writeText "wasm-ld" ''
    #!/bin/sh
    exec /usr/bin/wasm-ld ${lib.escapeShellArgs platform.linkerFlags} "$@"
  '';
in

stdenv.mkDerivation (finalAttrs: {
  pname = "clang";
  inherit version;
  inherit (llvm-toolchain-unwrapped) src;

  patches = [ ./wasm-port.patch ];

  # A compile of a large translation unit at -O2 needs well over the platform
  # default. wasm32 memories cannot exceed 4 GiB.
  maxMemory = 4 * 1024 * 1024 * 1024;

  nativeBuildInputs = [
    pkgs.cmake
    pkgs.ninja
    pkgs.python3
  ];

  # musl lacks __cxa_thread_atexit_impl, which libc++abi needs for lld's
  # thread_local objects with destructors.
  preConfigure = ''
    $CC -O2 -c ${./cxa-thread-atexit.c} -o $NIX_BUILD_TOP/cxa-thread-atexit.o
    cmakeFlagsArray+=("-DCMAKE_EXE_LINKER_FLAGS=$NIX_BUILD_TOP/cxa-thread-atexit.o")
  '';

  cmakeDir = "../llvm";
  cmakeBuildType = "Release";

  cmakeFlags = [
    "-DLLVM_ENABLE_PROJECTS=clang;lld"
    "-DLLVM_ENABLE_RUNTIMES="
    "-DLLVM_TARGETS_TO_BUILD=WebAssembly"
    "-DLLVM_HOST_TRIPLE=${platform.targetTriple}"
    "-DLLVM_DEFAULT_TARGET_TRIPLE=${platform.targetTriple}"
    # Every TableGen backend runs on the build machine. The build toolchain
    # is the same source, so its generators match.
    "-DLLVM_NATIVE_TOOL_DIR=${native}/bin"
    "-DLLVM_TABLEGEN=${native}/bin/llvm-tblgen"
    "-DCLANG_TABLEGEN=${native}/bin/clang-tblgen"
    "-DLLVM_ENABLE_THREADS=ON"
    "-DLLVM_ENABLE_PIC=OFF"
    "-DLLVM_BUILD_STATIC=ON"
    "-DBUILD_SHARED_LIBS=OFF"
    # wasm-ld has no rpath; CMake otherwise relinks at install.
    "-DCMAKE_BUILD_WITH_INSTALL_RPATH=ON"
    "-DCMAKE_SKIP_RPATH=ON"
    "-DLLVM_ENABLE_ZLIB=OFF"
    "-DLLVM_ENABLE_ZSTD=OFF"
    "-DLLVM_ENABLE_LIBXML2=OFF"
    "-DLLVM_ENABLE_LIBEDIT=OFF"
    "-DLLVM_ENABLE_LIBPFM=OFF"
    "-DLLVM_ENABLE_FFI=OFF"
    "-DLLVM_ENABLE_CURL=OFF"
    "-DLLVM_ENABLE_HTTPLIB=OFF"
    # No dladdr/backtrace symbolization, plugins, or unwind tables on wasm.
    "-DLLVM_ENABLE_BACKTRACES=OFF"
    "-DLLVM_ENABLE_PLUGINS=OFF"
    "-DLLVM_ENABLE_UNWIND_TABLES=OFF"
    "-DLLVM_ENABLE_CRASH_OVERRIDES=OFF"
    "-DLLVM_INCLUDE_TESTS=OFF"
    "-DLLVM_INCLUDE_BENCHMARKS=OFF"
    "-DLLVM_INCLUDE_EXAMPLES=OFF"
    "-DLLVM_INCLUDE_DOCS=OFF"
    "-DLLVM_INCLUDE_UTILS=OFF"
    "-DLLVM_BUILD_UTILS=OFF"
    "-DCLANG_ENABLE_ARCMT=OFF"
    "-DCLANG_ENABLE_STATIC_ANALYZER=OFF"
    "-DCLANG_ENABLE_OBJC_REWRITER=OFF"
    "-DCLANG_INCLUDE_TESTS=OFF"
    "-DCLANG_PLUGIN_SUPPORT=OFF"
    "-DCLANG_DEFAULT_RTLIB=compiler-rt"
    "-DCLANG_DEFAULT_CXX_STDLIB=libc++"
    "-DCLANG_DEFAULT_LINKER=lld"
  ];

  ninjaFlags = [
    "clang"
    "lld"
    "llvm-ar"
  ];

  # Only the three tools are built, so install them by hand rather than
  # through the full install target.
  installPhase = ''
    runHook preInstall
    usr=$out/usr
    mkdir -p $usr/bin $usr/lib/clang/${llvmMajorVersion}/lib
    cp bin/clang-${llvmMajorVersion} $usr/bin/clang
    ln -s clang $usr/bin/clang++
    ln -s clang $usr/bin/cc
    ln -s clang $usr/bin/c++
    cp bin/lld $usr/bin/lld
    # lld picks its flavour from argv[0].
    ln -s lld $usr/bin/wasm-ld
    cp bin/llvm-ar $usr/bin/llvm-ar
    ln -s llvm-ar $usr/bin/llvm-ranlib
    ln -s llvm-ar $usr/bin/ar
    ln -s llvm-ar $usr/bin/ranlib
    cp ${clangConfig} $usr/bin/${platform.targetTriple}.cfg
    install -Dm755 ${wasmLd} $usr/libexec/clang/wasm-ld

    cp -r lib/clang/${llvmMajorVersion}/include $usr/lib/clang/${llvmMajorVersion}/
    for dir in ${platform.targetTriple} wasm32 wasm32-unknown; do
      cp -r ${llvm-runtimes}/lib/clang/${llvmMajorVersion}/lib/$dir $usr/lib/clang/${llvmMajorVersion}/lib/
    done

    # The sysroot, at the paths the wasm Linux driver searches with no
    # --sysroot.
    cp -r ${sysroot}/include $usr/include
    cp -r ${sysroot}/lib/. $usr/lib/
    chmod -R u+w $usr
    # A gcc driver specs file naming the build-time sysroot; clang ignores it.
    rm $usr/lib/musl-gcc.specs
    runHook postInstall
  '';

  # /bin/sh runs the wasm-ld launcher.
  passthru.apk.depends = [ "busybox" ];

  # Guest compiler benchmark fixtures; see bench/README.md.
  passthru.bench = callPackage ./bench { clang = finalAttrs.finalPackage; };

  passthru.tests = {
    hello = vm-test.installedTest {
      name = "clang-hello";
      init = ./clang-test.sh;
      contents = [
        busybox
        finalAttrs.finalPackage
      ];
    };
  };

  meta.description = "C/C++ compiler and WebAssembly linker for the guest";
})
