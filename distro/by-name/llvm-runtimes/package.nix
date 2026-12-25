# compiler-rt builtins, libc++, and libc++abi cross-compiled for wasm.
{
  pkgs,
  lib,
  platform,
  llvm-toolchain-unwrapped,
  src ? llvm-toolchain-unwrapped.src,
  sysroot-base,
  # Given these runtimes, builds libc++ as shared libraries too, which link with
  # their compiler-rt; see libcxx.
  static-runtimes ? null,
}:

let
  llvmMajorVersion = lib.versions.major llvm-toolchain-unwrapped.version;
  shared = static-runtimes != null;

  cmakeFlags = [
    "-DCMAKE_BUILD_TYPE=Release"
    "-DCMAKE_SYSTEM_NAME=Linux"
    "-DCMAKE_SYSROOT=${sysroot-base}"
    "-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY"
    "-DCMAKE_C_COMPILER=${llvm-toolchain-unwrapped}/bin/clang"
    "-DCMAKE_CXX_COMPILER=${llvm-toolchain-unwrapped}/bin/clang++"
    "-DCMAKE_ASM_COMPILER=${llvm-toolchain-unwrapped}/bin/clang"
    "-DCMAKE_AR=${llvm-toolchain-unwrapped}/bin/llvm-ar"
    "-DCMAKE_RANLIB=${llvm-toolchain-unwrapped}/bin/llvm-ranlib"
    "-DCMAKE_C_COMPILER_TARGET=${platform.targetTriple}"
    "-DCMAKE_CXX_COMPILER_TARGET=${platform.targetTriple}"
    "-DCMAKE_ASM_COMPILER_TARGET=${platform.targetTriple}"
    "-DCMAKE_BUILD_WITH_INSTALL_RPATH=OFF"
    "-DCMAKE_SKIP_BUILD_RPATH=ON"
    "-DCMAKE_SKIP_INSTALL_RPATH=ON"
    "-DLLVM_ENABLE_RUNTIMES=compiler-rt;libunwind;libcxx;libcxxabi"
    "-DLLVM_DEFAULT_TARGET_TRIPLE=${platform.targetTriple}"
    "-DLLVM_BUILTIN_TARGETS=${platform.targetTriple}"
    "-DLLVM_ENABLE_PER_TARGET_RUNTIME_DIR=ON"
    "-DLLVM_INCLUDE_TESTS=OFF"
    "-DLLVM_INCLUDE_DOCS=OFF"
    "-DLLVM_BUILD_TOOLS=OFF"
    "-DLLVM_USE_LINKER=lld"
    "-DCOMPILER_RT_BUILD_CTX_PROFILE=OFF"
    "-DCOMPILER_RT_BUILD_CRT=OFF"
    "-DCOMPILER_RT_DEFAULT_TARGET_ONLY=ON"
    "-DCOMPILER_RT_BUILD_LIBFUZZER=OFF"
    "-DCOMPILER_RT_BUILD_MEMPROF=OFF"
    "-DCOMPILER_RT_BUILD_ORC=OFF"
    "-DCOMPILER_RT_BUILD_PROFILE=OFF"
    "-DCOMPILER_RT_BUILD_SANITIZERS=OFF"
    "-DCOMPILER_RT_BUILD_XRAY=OFF"
    (lib.cmakeBool "LIBCXX_ENABLE_SHARED" shared)
    "-DLIBCXX_HAS_MUSL_LIBC=ON"
    "-DLIBCXX_USE_COMPILER_RT=ON"
    (lib.cmakeBool "LIBCXXABI_ENABLE_SHARED" shared)
    "-DLIBCXXABI_USE_COMPILER_RT=ON"
    # musl has no __cxa_thread_atexit_impl. CMake's check finds every function,
    # as CMAKE_TRY_COMPILE_TARGET_TYPE keeps it from linking. Without it,
    # libc++abi runs thread_local destructors itself.
    "-DLIBCXXABI_HAS_CXA_THREAD_ATEXIT_IMPL=OFF"
    # On wasm libunwind is only Unwind-wasm.c: the personality-call glue and
    # _Unwind_RaiseException as a wasm `throw`. Folding it into libc++abi.a
    # keeps the driver's -lc++ -lc++abi link line sufficient.
    "-DLIBCXXABI_USE_LLVM_UNWINDER=ON"
    "-DLIBCXXABI_ENABLE_STATIC_UNWINDER=ON"
    "-DLIBCXXABI_STATICALLY_LINK_UNWINDER_IN_STATIC_LIBRARY=ON"
    "-DLIBUNWIND_ENABLE_SHARED=OFF"
    # libunwind's config.h treats any non-ELF, non-Mach-O target as Windows
    # and spells exports __declspec(dllexport). Hiding symbols skips that
    # branch, and visibility is meaningless in a static wasm link. A shared
    # libc++abi exports them.
    (lib.cmakeBool "LIBUNWIND_HIDE_SYMBOLS" (!shared))
    "-DLIBUNWIND_USE_COMPILER_RT=ON"
  ]
  ++ lib.optionals shared [
    # Another check that can't fail, for want of a link; there is no libatomic.
    "-DLIBCXX_HAS_ATOMIC_LIB=OFF"
    "-DCMAKE_SHARED_LINKER_FLAGS=-resource-dir=${static-runtimes}/lib/clang/${llvmMajorVersion}"
  ];
in

pkgs.stdenvNoCC.mkDerivation {
  pname = "llvm-runtimes";
  inherit (llvm-toolchain-unwrapped) version;
  inherit src;

  nativeBuildInputs = [
    pkgs.cmake
    pkgs.ninja
    pkgs.perl
    pkgs.python3
    llvm-toolchain-unwrapped
  ];

  configurePhase = ''
    runHook preConfigure
    # Assertions in compiler-rt and libc++abi embed __FILE__. These builds
    # use Clang directly, without the stdenv wrapper's path remapping.
    flags="-ffile-prefix-map=$PWD=."
    cmake -S runtimes -B build -G Ninja -DCMAKE_INSTALL_PREFIX="$out" \
      "-DCMAKE_C_FLAGS=$flags" "-DCMAKE_CXX_FLAGS=$flags" ${lib.escapeShellArgs cmakeFlags}
    runHook postConfigure
  '';

  buildPhase = ''
    runHook preBuild
    cmake --build build --target install -j$NIX_BUILD_CORES
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/clang/${llvmMajorVersion}/lib/${platform.targetTriple} $out/lib/clang/${llvmMajorVersion}/lib/wasm32 $out/lib/clang/${llvmMajorVersion}/lib/wasm32-unknown
    cp $out/lib/${platform.targetTriple}/libclang_rt.builtins.a $out/lib/clang/${llvmMajorVersion}/lib/${platform.targetTriple}/libclang_rt.builtins.a
    cp $out/lib/${platform.targetTriple}/libclang_rt.builtins.a $out/lib/clang/${llvmMajorVersion}/lib/wasm32/libclang_rt.builtins.a
    cp $out/lib/${platform.targetTriple}/libclang_rt.builtins.a $out/lib/clang/${llvmMajorVersion}/lib/wasm32-unknown/libclang_rt.builtins.a
    runHook postInstall
  '';

  # Linked into packages by the stdenv's toolchain; not installable on its own yet.
  meta.hydraPlatforms = [ ];
}
