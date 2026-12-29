# CUTOVER: goes when Rust programs are recipes.
#
# The canary for the Rust toolchain: std on wasm32-unknown-linux-musl,
# exercising the surface most likely to break with an ABI mistake in the libc
# port. Threads cover clone/futex/TLS, the mutex counter catches lost atomics,
# and the sleep/park_timeout assertions catch time64 timespec mismatches,
# which corrupt timeouts silently rather than failing loudly. The spawn test
# starts children from a program with other threads running.
{
  lib,
  rustPlatform,
  busybox,
  vm-test,
}:

let
  rust-smoke = rustPlatform.buildRustPackage {
    pname = "rust-smoke";
    version = "0.0.0";
    # Only what cargo reads, so editing this recipe does not rebuild it.
    src = lib.fileset.toSource {
      root = ./.;
      fileset = lib.fileset.unions [
        ./Cargo.lock
        ./Cargo.toml
        ./src
      ];
    };
    cargoLock.lockFile = ./Cargo.lock;
    # The Rust toolchain's canary, not a program for users.
    meta.hydraPlatforms = [ ];

    passthru.tests.threads = vm-test.installedTest {
      name = "rust-smoke-threads";
      cpus = 2;
      init = ./threads-test.sh;
      contents = [
        busybox
        rust-smoke
      ];
    };

    passthru.tests.spawn = vm-test.installedTest {
      name = "rust-smoke-spawn";
      cpus = 4;
      init = ./spawn-test.sh;
      contents = [
        busybox
        rust-smoke
      ];
    };
  };
in
rust-smoke
