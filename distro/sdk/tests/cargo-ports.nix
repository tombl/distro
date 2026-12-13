# Compare the SDK with a stock Cargo on the same offline registry source.
# Use a real crate so the produced program can also check the guest ABI.
{
  pkgs,
  rustPlatform,
  target,
}:
let
  vendor = pkgs.rustPlatform.importCargoLock { lockFile = ../../rust-smoke/Cargo.lock; };
in
pkgs.runCommandCC "sdk-cargo-ports"
  {
    nativeBuildInputs = [
      rustPlatform.cargo
      rustPlatform.rustc
    ];
    env = {
      HOST_CARGO = "${pkgs.cargo}/bin/cargo";
      HOST_TARGET = pkgs.stdenv.hostPlatform.rust.rustcTarget;
      TARGET = target;
      CARGO_NET_OFFLINE = "true";
      REGISTRY = "${vendor}";
      FRONTEND = "${rustPlatform.cargo.unwrapped}/bin/cargo";
      CONFIG = "${rustPlatform.cargoConfig}";
    };
  }
  ''
    bash ${./cargo-ports.sh}
  ''
