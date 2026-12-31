# CUTOVER: goes when the seeds build from recipes.
#
# The build-platform toolchain with the wasm runtimes in clang's resource
# directory. This is what gets cc-wrapped into the scope's stdenv, and what the
# devshell exposes for compiling wasm by hand. Its target is always wasm, so
# `ld` is wasm-ld.
{
  pkgs,
  lib,
  platform,
  llvm-runtimes,
  llvm-toolchain-unwrapped,
}:

let
  inherit (llvm-toolchain-unwrapped) version;
  llvmMajorVersion = lib.versions.major version;
  # LLD picks its driver from argv[0]. A symlink named ld or <triple>-ld
  # makes it dispatch to the ELF linker, even if it points at wasm-ld.
  ld = pkgs.writeShellScript "wasm-ld" ''
    exec ${llvm-toolchain-unwrapped}/bin/wasm-ld "$@"
  '';
in

pkgs.symlinkJoin {
  name = "llvm-toolchain-${version}";
  paths = [ llvm-toolchain-unwrapped ];
  passthru = {
    isClang = true;
    hardeningUnsupportedFlags = [
      "bindnow"
      "fortify"
      "fortify3"
      "pic"
      "pie"
      "relro"
      "shadowstack"
      "stackclashprotection"
      "stackprotector"
      "strictoverflow"
      "trivialautovarinit"
      "zerocallusedregs"
    ];
  };
  postBuild = ''
    # Clang looks for its resource directory relative to its real executable.
    # Keep only the driver local so it finds the guest builtins below.
    cp --remove-destination ${llvm-toolchain-unwrapped}/bin/clang-${llvmMajorVersion} $out/bin/
    mkdir -p $out/lib/clang/${llvmMajorVersion}/lib

    cp -r ${llvm-runtimes}/lib/clang/${llvmMajorVersion}/lib/${platform.targetTriple} $out/lib/clang/${llvmMajorVersion}/lib/
    cp -r ${llvm-runtimes}/lib/clang/${llvmMajorVersion}/lib/wasm32 $out/lib/clang/${llvmMajorVersion}/lib/
    cp -r ${llvm-runtimes}/lib/clang/${llvmMajorVersion}/lib/wasm32-unknown $out/lib/clang/${llvmMajorVersion}/lib/

    ln -sf ${ld} $out/bin/ld
  '';
}
