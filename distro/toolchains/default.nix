# The native bootstrap has its own overrideScope. Only the language builders
# consume the final target stdenv. LLVM, the kernel, libc and the sysroot
# precede it and build with the native pkgs.
{
  pkgs,
  debug,
  platform,
  stdenv,
}:

let
  inherit (pkgs) lib;
  inputs = {
    inherit
      lib
      pkgs
      debug
      platform
      stdenv
      ;
  };
in
lib.makeScope (scope: lib.callPackageWith (inputs // scope)) (
  self:
  let
    inherit (self) callPackage;
  in
  {
    apk-tools-src = callPackage ../packages/apk-tools/source.nix { };
    apk-tools-host = pkgs.apk-tools.overrideAttrs (_old: {
      version = "3.0.5";
      src = self.apk-tools-src;
    });

    llvm-toolchain-unwrapped = callPackage ./llvm/toolchain/unwrapped.nix { };
    llvm-runtimes = callPackage ./llvm/runtimes/package.nix { };
    llvm-toolchain = callPackage ./llvm/toolchain/package.nix { };
    linux = callPackage ./linux/package.nix { };
    musl = callPackage ./musl/package.nix { };
    sysroot-base = callPackage ./sysroot-base/package.nix { };
    sysroot = callPackage ./sysroot/package.nix { };

    rustc-wasm-linux = callPackage ./rust/rustc/package.nix { };
    rust-toolchain = callPackage ./rust/toolchain/package.nix { };
    rust-compat = callPackage ./rust/compat/package.nix { };
    rust-crate-patches = callPackage ./rust/crate-patches/package.nix { };
    rustPlatform = callPackage ./rust/platform/package.nix { };
  }
)
