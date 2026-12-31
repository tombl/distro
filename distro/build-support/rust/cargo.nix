# Build the frontend from the same source distribution as rustc. The tarball
# includes Cargo's entire vendor tree, so this adds no registry fetches.
{
  pkgs,
  rustc-wasm-linux,
  targetTriple,
}:

pkgs.rustPlatform.buildRustPackage {
  pname = "lowland-cargo";
  inherit (rustc-wasm-linux) src version;
  sourceRoot = "rustc-nightly-src/src/tools/cargo";
  unpackPhase = ''
    runHook preUnpack
    tar -xf "$src" "$sourceRoot" rustc-nightly-src/vendor
    chmod -R u+w "$sourceRoot"
    runHook postUnpack
  '';
  cargoVendorDir = "../../../vendor";
  patches = [ ./target-ports.patch ];
  cargoBuildFlags = [
    "--frozen"
    "-p"
    "cargo"
    "--bin"
    "cargo"
  ];

  nativeBuildInputs = [
    pkgs.pkg-config
    pkgs.python3
    pkgs.perl
    pkgs.cmake
    pkgs.gitMinimal
  ];
  buildInputs = [
    pkgs.libgit2
    pkgs.libssh2
    pkgs.curl
    pkgs.openssl
    pkgs.zlib
    pkgs.sqlite
  ];
  env = {
    LOWLAND_TARGET = targetTriple;
    OPENSSL_NO_VENDOR = "1";
    LIBSSH2_SYS_USE_PKG_CONFIG = "1";
    LIBSQLITE3_SYS_USE_PKG_CONFIG = "1";
  };

  # Exercise the shipped frontend with the target toolchain and a stock
  # Cargo.lock in the SDK checks.
  doCheck = false;
}
