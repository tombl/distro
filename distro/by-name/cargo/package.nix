# cargo as a guest program, from the source rustc is built from.
{
  lib,
  llvm-toolchain,
  openssl,
  pkgs,
  rustPlatform,
  rustc-wasm-linux,
}:

let
  # openssl-sys links libatomic on every 32-bit target. Atomics are
  # instructions here, so there is nothing to put in it.
  libatomic = pkgs.runCommand "libatomic-empty" { } ''
    mkdir -p $out/lib
    ${llvm-toolchain}/bin/llvm-ar rcs $out/lib/libatomic.a
  '';
in
rustPlatform.buildRustPackage {
  pname = "cargo";
  inherit (rustc-wasm-linux) version src;

  unpackCmd = ''
    tar -xJf $curSrc rustc-${rustc-wasm-linux.version}-src/vendor rustc-${rustc-wasm-linux.version}-src/src/tools/cargo
  '';
  sourceRoot = "rustc-${rustc-wasm-linux.version}-src/src/tools/cargo";
  cargoVendorDir = "../../../vendor";
  patches = [ ./ports.patch ];

  # A registry index and a large dependency graph need more than the default.
  maxMemory = 1024 * 1024 * 1024;

  buildInputs = [
    libatomic
    openssl
  ];

  cargoBuildFlags = [
    "--bin"
    "cargo"
  ];
  buildFeatures = [
    "vendored-libgit2"
    "curl/static-curl"
  ];
  doCheck = false;

  env = {
    # Accept what rustc of this version accepts.
    CFG_RELEASE_CHANNEL = "nightly";
    OPENSSL_DIR = "${openssl}";
    OPENSSL_NO_VENDOR = 1;
    LIBZ_SYS_STATIC = 1;
    # As in the sqlite3 recipe: there is no shared memory for a WAL, and no mmap.
    LIBSQLITE3_FLAGS = "-DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0";
  };

  preBuild = ''
    export CFG_RELEASE="$(rustc --version --verbose | sed -n 's/^release: //p')"
  '';

  installPhase = ''
    runHook preInstall
    install -Dm755 target/*/release/cargo $out/usr/bin/cargo
    runHook postInstall
  '';

  meta = {
    description = "Rust package manager and build tool for the guest";
    license = [
      lib.licenses.mit
      lib.licenses.asl20
    ];
    # Only in the Rust seed so far.
    hydraPlatforms = [ ];
  };
}
