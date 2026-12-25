# The checks of a distro checkout, with an already built vmlinux.wasm in place of its kernel.
{ tree, kernel }:
let
  flake = builtins.getFlake "git+file://${tree}";
  lib = flake.inputs.nixpkgs.lib;
  scope = flake.legacyPackages.x86_64-linux.overrideScope (_: prev: {
    linux = prev.linux.overrideAttrs {
      src = /. + kernel;
      dontUnpack = true;
      buildPhase = "mkdir -p $out; cp $src $out/vmlinux.wasm";
    };
    # kselftests builds from the kernel's source, which stays the pinned one.
    kselftests = prev.kselftests.override { src = prev.linux.src; };
  });
in
{ inherit scope; checks = import (tree + "/checks.nix") { inherit lib; } (lib.filterAttrs (_: lib.isDerivation) (scope // scope.jsPackages // scope.apps)); }
