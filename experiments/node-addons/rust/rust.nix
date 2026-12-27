let
  distro = builtins.getFlake "github:tombl/distro/4eea57175246df8688847b5e88cde00ce676c2e9";
  wasm = distro.legacyPackages.x86_64-linux;
in { inherit (wasm) rust-toolchain rustPlatform rust-compat rust-crate-patches rustc-wasm-linux; inherit wasm; }
