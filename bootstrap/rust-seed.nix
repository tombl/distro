# The Rust seed: rustc, cargo and the guest's standard library, for recipes
# that build Rust programs. It holds no C tools: a build uses it together with
# the build seed, whose Clang links every program and compiles C in crates.
#
# It is an EROFS image of just the files a build needs, not an mkImage: its
# hash is what recipes pin, so nothing but a changed tool may change it.
{
  build-seed,
  busybox,
  cargo,
  lib,
  pkgs,
  platform,
  rustc,
  vm-test ? null,
}:

let
  rust-seed =
    pkgs.runCommand "lowland-rust-seed.erofs" { nativeBuildInputs = [ pkgs.erofs-utils ]; }
      ''
        lib=usr/lib/rustlib/${platform.targetTriple}/lib
        install -Dm755 -t root/usr/bin ${cargo}/usr/bin/cargo ${rustc}/usr/bin/rustc
        ln -s rustc root/usr/bin/rustdoc
        install -Dm644 -t root/$lib ${rustc}/$lib/*
        # The empty crate the standard library was built for.
        rm root/$lib/libsysroot_build-*.rlib

        # Uncompressed, for the reason given in seed.nix.
        mkfs.erofs --all-root --all-time -T 0 -U 00000000-0000-0000-0000-000000000000 -x-1 $out root
      '';
in
rust-seed
// lib.optionalAttrs (vm-test != null) {
  # Builds programs in a guest from the two seeds alone.
  tests.build = vm-test.installedTest {
    name = "rust-seed-build";
    cpus = 4;
    init = ./rust-seed-test.sh;
    contents = [ busybox ];
    disks = [
      build-seed
      rust-seed
    ];
  };
}
