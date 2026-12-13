# The SDK and cross builds share a catalog of prepared sources. Index each
# tree by the identity of the unmodified crate that Cargo locked.
{
  lib,
  pkgs,
  rust-toolchain,
  rust-compat,
}:

let
  fetchCrateSource = import ../rust-crate-source.nix { inherit pkgs; };

  mkPatchedCrate =
    {
      name,
      version,
      hash,
      patch ? null,
      patches ? [ ],
      normalizeCrLf ? false,
    }:
    let
      upstream = fetchCrateSource { inherit name version hash; };
    in
    pkgs.runCommand "${name}-${version}-wasm32-linux"
      {
        inherit (upstream) passthru;
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${upstream} $out
        chmod -R u+w $out
        ${lib.optionalString normalizeCrLf "sed -i 's/\\r$//' $out/src/lib.rs"}
        ${lib.concatMapStrings (cratePatch: "patch -p1 -d $out < ${cratePatch}\n") (
          patches ++ lib.optional (patch != null) patch
        )}
      '';

  preparedCrates = map mkPatchedCrate [
    {
      name = "gix-index";
      version = "0.53.0";
      hash = "sha256-NtRfguxaTXVC6llemtFuA+JsjLTyIeW8n83PRp9jpoE=";
      patch = ./gix-index-file-io-wasm.patch;
    }
    {
      name = "gix-ref";
      version = "0.65.0";
      hash = "sha256-m7+84d/X1/hGnd7201GDdq/2ZDSPFTy+D8PljvmT0k4=";
      patch = ./gix-ref-file-io-wasm.patch;
    }
    {
      name = "gix-odb";
      version = "0.82.0";
      hash = "sha256-f63Fn2+g+d1EXs7uYQYKK1nKVX9I2p/Gd/Vn21NbeCo=";
      patch = ./gix-odb-file-io-wasm.patch;
    }
    {
      name = "gix-pack";
      version = "0.72.0";
      hash = "sha256-yj5/FybNLAzRzx/CC+io5iPwsWPx+Nb8g2z7m8jNdYs=";
      patch = ./gix-pack-file-io-wasm.patch;
    }
    {
      name = "gix-commitgraph";
      version = "0.37.1";
      hash = "sha256-f2ddDfSEp/akfmS9bzEa9InZR8AyOwVk820U89d2Krs=";
      patch = ./gix-commitgraph-file-io-wasm.patch;
    }
    {
      name = "filetime";
      version = "0.2.29";
      hash = "sha256-XCh6M8fwpiDDjmQef2CCdxOYezwPJujdyUYsxpz3V1k=";
      patch = ./filetime-wasm32-linux-unix.patch;
    }
    {
      name = "sysinfo";
      version = "0.33.1";
      hash = "sha256-T8hYJI6gG2bxnY6KbVX0Her5Hp1JUkb9ATaNmZNcbAE=";
      patch = ./sysinfo-wasm32-linux-libc.patch;
    }
    {
      name = "sysinfo";
      version = "0.29.11";
      hash = "sha256-zXJ/xCPCBg9sktlTTO92XGWm7T9CigPX3vdKjENI5mY=";
      patch = ./sysinfo-old-wasm32-linux-libc.patch;
    }
    {
      name = "sysinfo";
      version = "0.37.2";
      hash = "sha256-FmB9XK/9HAfOBzUo+e2XLYjbFd1EAj+lcUKWO+P+sR8=";
      patch = ./sysinfo-new-wasm32-linux-libc.patch;
    }
    {
      name = "sysinfo";
      version = "0.39.6";
      hash = "sha256-0gcd+USJFbccT+bSXerxwi8SvSNPAVQLdzEruOQTYeY=";
      patch = ./sysinfo-new-wasm32-linux-libc.patch;
    }
    {
      name = "console";
      version = "0.15.7";
      hash = "sha256-ySbgDMcO3v3GTTpf8xzGW7l6NGAJd2K9I6+02BRfzPg=";
      patch = ./console-wasm32-linux-unix.patch;
    }
    {
      name = "console";
      version = "0.15.11";
      hash = "sha256-BUzLWxD58sv1HrNVyh0FwtJ5zhgEaI0Nt0tHM6Wur9g=";
      patch = ./console-new-wasm32-linux-unix.patch;
    }
    {
      name = "rand_os";
      version = "0.1.3";
      hash = "sha256-e3X2dqHgU/xWLq+7R4ONZ8hIAeOPwbpFno8YDeq9UHE=";
      patch = ./rand-os-wasm32-linux.patch;
    }
    {
      name = "instant";
      version = "0.1.13";
      hash = "sha256-4CQoGdFTy6S0sFpajyp+m7+XtgVbKgArOVyWtf88AiI=";
      patch = ./instant-wasm32-linux-native.patch;
      normalizeCrLf = true;
    }
    {
      name = "libgit2-sys";
      version = "0.18.7+1.9.6";
      hash = "sha256-I8c5HkufT/qxpiQiPMHXOF/5pnj0kHaK3XF95+ovTYk=";
      patch = ./libgit2-sys-wasm32-linux.patch;
    }
    {
      name = "libgit2-sys";
      version = "0.18.5+1.9.4";
      hash = "sha256-AF1q5urBkSkGBz4Gn322Cx+pjgUqaCJ4JK/j46HFnKI=";
      patch = ./libgit2-sys-wasm32-linux.patch;
    }
    {
      name = "libgit2-sys";
      version = "0.18.0+1.9.0";
      hash = "sha256-4aEXRl5+FZfo/r6ouwxBDxx/uTseHN3zQ2P4OQNn/+w=";
      patch = ./libgit2-sys-wasm32-linux.patch;
    }
    {
      name = "libz-sys";
      version = "1.1.12";
      hash = "sha256-2XE3sl4yGnPu8UGNHV0u2k134SgT+OberYS8UsWHCns=";
      patch = ./libz-sys-wasm32-linux-libc.patch;
    }
    {
      name = "libz-sys";
      version = "1.1.23";
      hash = "sha256-FdEYu/N3EGDnMRzHuwVFsB0IqLSn3pSRmN7B+gyhwPc=";
      patch = ./libz-sys-wasm32-linux-libc.patch;
    }
    {
      name = "chrono";
      version = "0.4.31";
      hash = "sha256-fyxoW60+s9RaATVM7bfV+qZhlNHVi6biZ6jeeI952zg=";
      patch = ./chrono-wasm32-linux-unix.patch;
    }
    {
      name = "page_size";
      version = "0.6.0";
      hash = "sha256-MNWyGU7RMZHBmZrgcEt4OfsYOE+iLkm1fuqpfXnOQNo=";
      patch = ./page-size-wasm32-linux-unix.patch;
    }
    {
      name = "criterion";
      version = "0.8.2";
      hash = "sha256-lQBGsqokkvmlNvX0+aPee54kduV14FvWwzM3Gt1NmPM=";
      patch = ./criterion-wasm32-linux-threads.patch;
    }
    {
      name = "dirs";
      version = "5.0.1";
      hash = "sha256-RMRanQPWZ2ZSvLXnJMfpiN4aytI6cRtSF6ucvsvsIiU=";
      patch = ./dirs-wasm32-linux-native.patch;
    }
    {
      name = "dirs";
      version = "6.0.0";
      hash = "sha256-w+iqlNdRQSKEgClafQ5/62ILGlrZ8SvEC+YkEeOMzk4=";
      patch = ./dirs-wasm32-linux-native.patch;
    }
    {
      name = "dirs";
      version = "7.0.0";
      hash = "sha256-jVfUI7PILom5okyjCR/uYfRWom7b0o0mxlkG9LwdzY8=";
      patch = ./dirs-wasm32-linux-native.patch;
    }
    {
      name = "is_executable";
      version = "1.0.6";
      hash = "sha256-gstqn2ddqWjGO2IIxkG53KWPwBM65TN1c2sXZ7DKuL0=";
      patch = ./is-executable-wasm32-linux.patch;
    }
    {
      name = "libsqlite3-sys";
      version = "0.38.2";
      hash = "sha256-8dIL7xf1E7mzAEUyIzGHdpzQcteQlx9OTaDjRutkAeg=";
      patch = ./libsqlite3-sys-no-mmap.patch;
    }
    {
      name = "nix";
      version = "0.23.2";
      hash = "sha256-jzeQwAoBUBEt4PTNFh49f8Sy2KVUL/w18JmiVirss1w=";
      patch = ./nix-0.23-ioctl.patch;
    }
    {
      name = "nix";
      version = "0.26.4";
      hash = "sha256-WYvq88xv3Zpd+xYwwoAMes0x33qvD1ZXlvuitTyhrxs=";
      patch = ./nix-0.26-ioctl.patch;
    }
    {
      name = "tokio";
      version = "1.53.1";
      hash = "sha256-ICyuqHG2lmglDSQgcISetJW+F47Wl6PpiuvOW8gaC+0=";
      patch = ./tokio-wasm32-linux.patch;
    }
  ];

  sources =
    preparedCrates
    ++ builtins.attrValues rust-toolchain.libcSrcs
    ++ builtins.attrValues rust-compat.linuxRawSys
    ++ builtins.attrValues rust-compat.rustix
    ++ builtins.attrValues rust-compat.mio;

  entry = path: {
    name = "${path.crateName}/${path.version}/${
      builtins.convertHash {
        inherit (path) hash;
        hashAlgo = "sha256";
        toHashFormat = "base16";
      }
    }";
    inherit path;
  };
in
{
  package = pkgs.linkFarm "rust-crate-patches" (
    map entry sources
    # The unported bindings can compile successfully with the wrong ABI.
    # Other crates may have gained support in a newer version.
    ++
      map
        (name: {
          name = "${name}/required";
          path = pkgs.emptyFile;
        })
        [
          "libc"
          "linux-raw-sys"
        ]
  );
}
