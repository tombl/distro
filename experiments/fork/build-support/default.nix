# Local experiment: prebuilt musl fork objects and the post-link pass.
{ pkgs }:
{
  lib = pkgs.runCommand "libfork" { } "mkdir $out; cp ${./libfork.a} $out/libfork.a; cp ${./fork-wasm.h} $out/fork-wasm.h";
  forkify = pkgs.rustPlatform.buildRustPackage {
    name = "forkify";
    src = ./forkify;
    cargoLock.lockFile = ./forkify/Cargo.lock;
  };
}
