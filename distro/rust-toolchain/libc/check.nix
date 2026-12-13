# Exercise every prepared version through normal Cargo resolution. Generate
# the offline registry from upstream checksums just as for a consumer lock.
{
  lib,
  pkgs,
  stdenv,
  platform,
  rustPlatform,
  busybox,
  vm-test,
}:

let
  releases = import ./releases.nix;
  registry = pkgs.rustPlatform.importCargoLock {
    lockFileContents = ''
      version = 4
      ${lib.concatStringsSep "\n" (
        lib.mapAttrsToList (version: hash: ''
          [[package]]
          name = "libc"
          version = "${version}"
          source = "registry+https://github.com/rust-lang/crates.io-index"
          checksum = "${
            builtins.convertHash {
              inherit hash;
              hashAlgo = "sha256";
              toHashFormat = "base16";
            }
          }"
        '') releases
      )}
    '';
  };
  probes =
    pkgs.runCommandCC "rust-libc-probes"
      {
        nativeBuildInputs = [
          rustPlatform.cargo
          rustPlatform.rustc
        ];
      }
      ''
        ${stdenv.cc}/bin/${stdenv.cc.targetPrefix}cc -fsyntax-only ${./check.c}
        rustc --print cfg --target ${platform.system.rust.rustcTargetSpec} >lowland.cfg
        rustc --print cfg --target wasm32-wali-linux-musl >wali.cfg
        rustc --print cfg --target wasm64-lowland-linux-musl >lowland64.cfg
        grep -Fx 'target_vendor="lowland"' lowland.cfg
        grep -Fx 'target_abi=""' lowland.cfg
        grep -Fx 'target_vendor="lowland"' lowland64.cfg
        grep -Fx 'target_pointer_width="64"' lowland64.cfg
        grep -Fx 'target_abi=""' wali.cfg
        grep -Fx 'target_vendor="unknown"' wali.cfg
        export HOME=$PWD CARGO_HOME=$PWD/.cargo CARGO_NET_OFFLINE=true
        mkdir -p "$CARGO_HOME" src "$out/bin"
        cp ${./check.rs} src/main.rs
        cat >"$CARGO_HOME/config.toml" <<EOF
        [source.crates-io]
        replace-with = "vendor"
        [source.vendor]
        directory = "${registry}"
        EOF

        for release in ${toString (builtins.attrNames releases)}; do
          cat >Cargo.toml <<EOF
        [package]
        name = "libc-probe"
        version = "$release"
        edition = "2024"

        [dependencies]
        libc = "=$release"

        [features]
        timedjoin = []
        EOF
          # libc gained pthread_timedjoin_np in 0.2.179.
          case $release in
            0.2.177|0.2.178) features=() ;;
            *) features=(--features timedjoin) ;;
          esac
          ${pkgs.cargo}/bin/cargo generate-lockfile
          cargo build --frozen --release "''${features[@]}"
          cp target/${platform.system.rust.rustcTargetSpec}/release/libc-probe "$out/bin/probe-$release"
        done
      '';
in
vm-test.installedTest {
  name = "rust-libc";
  contents = [
    busybox
    probes
  ];
  init = pkgs.writeText "init" ''
    #!/bin/busybox sh
    for probe in /bin/probe-*; do
      if ! "$probe"; then
        echo "::vm-test::fail"
        while :; do :; done
      fi
    done
    echo "::vm-test::pass"
    while :; do :; done
  '';
}
