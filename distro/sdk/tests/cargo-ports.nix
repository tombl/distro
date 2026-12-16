# Compare the SDK with a stock Cargo on the same offline registry source.
# Use a real crate so the produced program can also check the guest ABI.
{
  pkgs,
  rustPlatform,
  target,
}:
let
  vendor = pkgs.rustPlatform.importCargoLock {
    # Offer a newer registry version than the project's path patch.
    lockFileContents = builtins.readFile ../../tests/rust-smoke/Cargo.lock + ''

      [[package]]
      name = "cfg-if"
      version = "1.0.4"
      source = "registry+https://github.com/rust-lang/crates.io-index"
      checksum = "9330f8b2ff13f34540b44e946ef35111825727b38d33286ef986142615121801"
    '';
  };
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
