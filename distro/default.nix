# The public scope. Downstream callPackage sees the target packages, builders
# and toolchains, plus lib and the native pkgs. Tests and deployment have their
# own callPackage in internal.nix, built against the final, overridable scope.
{
  pkgs,
  debug ? false,
  sourceVersion ? "0",
}:

let
  inherit (pkgs) lib;
in
lib.makeScope (scope: lib.callPackageWith ({ inherit lib pkgs; } // scope)) (
  self:
  let
    internal = import ./internal.nix {
      inherit pkgs sourceVersion;
      wasmpkgs = self;
    };
  in
  internal.programs
  // {
    inherit debug;
    platform = self.callPackage ./toolchains/platform.nix { };
    toolchains = import ./toolchains {
      inherit pkgs;
      inherit (self) debug platform stdenv;
    };

    # Keep stdenv's own override for the debug adapter. callPackage would
    # replace it with an override of the arguments to stdenv.nix.
    stdenvRelease = import ./toolchains/stdenv.nix {
      inherit pkgs;
      inherit (self) platform;
      inherit (self.toolchains) llvm-toolchain sysroot;
    };
    stdenvDebug = pkgs.stdenvAdapters.keepDebugInfo self.stdenvRelease;
    stdenv = if self.debug then self.stdenvDebug else self.stdenvRelease;
    buildGoModule = self.toolchains.go-toolchain.buildGoModule;
    inherit (self.toolchains) rustPlatform;

    mkApk = internal.apk.packageFrom;
    mkImage = self.callPackage ./image {
      inherit (internal) apk;
      scope = self;
    };
  }
)
