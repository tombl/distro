# The .config that main's `make defconfig` (and debug.config) gives, without compiling.
{ tree, debug }:
let
  flake = builtins.getFlake "git+file://${tree}";
  linux = flake.legacyPackages.x86_64-linux.linux.override { inherit debug; };
in linux.overrideAttrs (old: {
  buildPhase = builtins.head (builtins.split "# Optional features" (builtins.replaceStrings [ "make vmlinux.wasm" ] [ "# Optional features" ] old.buildPhase)) + "\ncp .config $out/config\n";
})
