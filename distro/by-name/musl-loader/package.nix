# musl's shared libc, which is also the program that loads dynamically linked
# programs. A package with such a program depends on this one.
{
  lib,
  musl,
  llvm-runtimes,
  llvm-toolchain-unwrapped,
  platform,
}:

musl.overrideAttrs rec {
  name = "${pname}-${version}";
  pname = "musl-loader";
  version = "1.2.6";

  buildPhase = ''
    runHook preBuild
    make -j$NIX_BUILD_CORES lib/libc.so \
      LDFLAGS_AUTO=-Wl,--dynamic-list=dynamic.list \
      LIBCC=${llvm-runtimes}/lib/clang/${lib.versions.major llvm-toolchain-unwrapped.version}/lib/${platform.targetTriple}/libclang_rt.builtins.a
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    install -D lib/libc.so $out/lib/ld-musl-wasm32.so.1
    runHook postInstall
  '';

  meta = {
    description = "Loader of dynamically linked programs, and the C library that they share";
    license = lib.licenses.mit;
  };
}
