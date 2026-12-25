# What the suites run in on native Linux: a musl shell and the tools a guest has.
# run.ts compiles each program under test from its recipe's release, with musl.
{
  flake ? builtins.getFlake (toString ../../../..),
  pkgs ? flake.inputs.nixpkgs.legacyPackages.x86_64-linux,
}:

let
  static = pkgs.pkgsStatic;
  inherit (static.stdenv) cc;
in
pkgs.runCommand "suites-native" { } ''
  mkdir -p $out/bin $out/cc
  for package in ${
    toString (
      (with static; [
        bash
        bzip2
        gawk
        gnugrep
        gnumake
        xz
        zstd
      ])
      # These only help the tests along, so they are the ones nixpkgs has built.
      ++ (with pkgs; [
        coreutils
        diffutils
        findutils
        gnupatch
        gnused
        perl
      ])
    )
  }; do ln -s $package/bin/* $out/bin/; done
  rm -f $out/bin/sh
  for tool in ${cc}/bin/* ${cc.bintools}/bin/*; do
    name=''${tool##*/}
    ln -sf $tool $out/cc/''${name#${cc.targetPrefix}}
  done
  ln -sf ${cc}/bin/${cc.targetPrefix}cc $out/cc/cc
  # git's only library.
  ln -s ${static.zlib.dev}/include ${static.zlib}/lib $out/
  # jq's tests need "script -e", which BusyBox doesn't have.
  ln -s ${pkgs.util-linux}/bin/script $out/bin/
  # Everything else, and the shell, is BusyBox's.
  mkdir $out/sbin
  ln -s ${static.busybox}/bin/* $out/sbin/
  ln -sf ${static.bash}/bin/bash $out/sbin/bash
''
