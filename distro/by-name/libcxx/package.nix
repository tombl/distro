# The shared C++ library, for dynamically linked programs. They and the libraries
# that they load must use one copy of it, to catch each other's exceptions.
{
  lib,
  pkgs,
  llvm-runtimes,
  musl-loader,
  platform,
  sysroot-base,
}:

let
  runtimes = llvm-runtimes.override {
    static-runtimes = llvm-runtimes;
    sysroot-base = pkgs.runCommand "sysroot-shared" { } ''
      cp -r ${sysroot-base} $out
      chmod u+w $out/lib
      cp ${musl-loader}/lib/ld-musl-wasm32.so.1 $out/lib/libc.so
    '';
  };
in

pkgs.runCommand "libcxx-${runtimes.version}"
  {
    pname = "libcxx";
    inherit (runtimes) version;
    passthru.apk.depends = [ "musl-loader" ];
    meta = {
      description = "Shared C++ standard library";
      license = lib.licenses.ncsa;
    };
  }
  ''
    mkdir -p $out/lib
    cp -L ${runtimes}/lib/${platform.targetTriple}/libc++{,abi}.so.1 $out/lib/
  ''
