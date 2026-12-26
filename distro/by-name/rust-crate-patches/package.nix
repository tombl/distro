# Exact-version crates which make crates.io dependency graphs treat the target
# as ordinary Linux and Unix. Cargo consumes this catalog globally through its
# configuration; package expressions never select transitive patches.
{
  fetchCrateSource,
  lib,
  pkgs,
  rust-toolchain,
  rust-compat,
}:

let
  mkPatchedCrate =
    {
      name,
      version,
      hash,
      patch,
    }:
    let
      upstream = fetchCrateSource { inherit name version hash; };
    in
    pkgs.runCommand "${name}-${version}-wasm32-linux"
      {
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${upstream} $out
        chmod -R u+w $out
        patch -p1 -d $out < ${patch}
      '';

  patchedSources = {
    gix_index_0_53 = {
      package = "gix-index";
      path = mkPatchedCrate {
        name = "gix-index";
        version = "0.53.0";
        hash = "sha256-NtRfguxaTXVC6llemtFuA+JsjLTyIeW8n83PRp9jpoE=";
        patch = ./gix-index-file-io-wasm.patch;
      };
    };
    gix_ref_0_65 = {
      package = "gix-ref";
      path = mkPatchedCrate {
        name = "gix-ref";
        version = "0.65.0";
        hash = "sha256-m7+84d/X1/hGnd7201GDdq/2ZDSPFTy+D8PljvmT0k4=";
        patch = ./gix-ref-file-io-wasm.patch;
      };
    };
    gix_odb_0_82 = {
      package = "gix-odb";
      path = mkPatchedCrate {
        name = "gix-odb";
        version = "0.82.0";
        hash = "sha256-f63Fn2+g+d1EXs7uYQYKK1nKVX9I2p/Gd/Vn21NbeCo=";
        patch = ./gix-odb-file-io-wasm.patch;
      };
    };
    gix_pack_0_72 = {
      package = "gix-pack";
      path = mkPatchedCrate {
        name = "gix-pack";
        version = "0.72.0";
        hash = "sha256-yj5/FybNLAzRzx/CC+io5iPwsWPx+Nb8g2z7m8jNdYs=";
        patch = ./gix-pack-file-io-wasm.patch;
      };
    };
    gix_commitgraph_0_37 = {
      package = "gix-commitgraph";
      path = mkPatchedCrate {
        name = "gix-commitgraph";
        version = "0.37.1";
        hash = "sha256-f2ddDfSEp/akfmS9bzEa9InZR8AyOwVk820U89d2Krs=";
        patch = ./gix-commitgraph-file-io-wasm.patch;
      };
    };
    filetime_0_2_29 = {
      package = "filetime";
      path = mkPatchedCrate {
        name = "filetime";
        version = "0.2.29";
        hash = "sha256-XCh6M8fwpiDDjmQef2CCdxOYezwPJujdyUYsxpz3V1k=";
        patch = ./filetime-wasm32-linux-unix.patch;
      };
    };
    libz_sys_1_1_23 = {
      package = "libz-sys";
      path = mkPatchedCrate {
        name = "libz-sys";
        version = "1.1.23";
        hash = "sha256-FdEYu/N3EGDnMRzHuwVFsB0IqLSn3pSRmN7B+gyhwPc=";
        patch = ./libz-sys-wasm32-linux-libc.patch;
      };
    };
    tar_0_4_46 = {
      package = "tar";
      path = mkPatchedCrate {
        name = "tar";
        version = "0.4.46";
        hash = "sha256-P2Ih2aYAPHg5jjsjmWnzUleCWN9IyOsFHKra4AFbyEA=";
        patch = ./tar-wasm32-linux-unix.patch;
      };
    };
    page_size_0_6 = {
      package = "page_size";
      path = mkPatchedCrate {
        name = "page_size";
        version = "0.6.0";
        hash = "sha256-MNWyGU7RMZHBmZrgcEt4OfsYOE+iLkm1fuqpfXnOQNo=";
        patch = ./page-size-wasm32-linux-unix.patch;
      };
    };
    criterion_0_8 = {
      package = "criterion";
      path = mkPatchedCrate {
        name = "criterion";
        version = "0.8.2";
        hash = "sha256-lQBGsqokkvmlNvX0+aPee54kduV14FvWwzM3Gt1NmPM=";
        patch = ./criterion-wasm32-linux-threads.patch;
      };
    };
    is_executable_1_0_6 = {
      package = "is_executable";
      path = mkPatchedCrate {
        name = "is_executable";
        version = "1.0.6";
        hash = "sha256-gstqn2ddqWjGO2IIxkG53KWPwBM65TN1c2sXZ7DKuL0=";
        patch = ./is-executable-wasm32-linux-unix.patch;
      };
    };
    object_0_36_7 = {
      package = "object";
      path = mkPatchedCrate {
        name = "object";
        version = "0.36.7";
        hash = "sha256-YpSOFNkj6pXqLHyGxxATE4tmUluGvcCNLcwmK9tJe4c=";
        patch = ./object-native-file-wasm32-linux.patch;
      };
    };
    libgit2_sys_0_18_7 = {
      package = "libgit2-sys";
      path = mkPatchedCrate {
        name = "libgit2-sys";
        version = "0.18.7+1.9.6";
        hash = "sha256-I8c5HkufT/qxpiQiPMHXOF/5pnj0kHaK3XF95+ovTYk=";
        patch = ./libgit2-sys-0.18.7-wasm32-linux.patch;
      };
    };
    libz_sys_1_1_29 = {
      package = "libz-sys";
      path = mkPatchedCrate {
        name = "libz-sys";
        version = "1.1.29";
        hash = "sha256-hbyWV3c4KLkO62Ja3/EO6sg8whu/2OI6A+qoozyeKNk=";
        patch = ./libz-sys-1.1.29-wasm32-linux.patch;
      };
    };
    object_0_39_1 = {
      package = "object";
      path = mkPatchedCrate {
        name = "object";
        version = "0.39.1";
        hash = "sha256-LlpsCYx6O2VHN4CT9cwwvFT9NhznEeBSk6XMWJVic5s=";
        patch = ./object-0.39.1-wasm32-linux.patch;
      };
    };
    dirs_6 = {
      package = "dirs";
      path = mkPatchedCrate {
        name = "dirs";
        version = "6.0.0";
        hash = "sha256-w+iqlNdRQSKEgClafQ5/62ILGlrZ8SvEC+YkEeOMzk4=";
        patch = ./dirs-wasm32-linux-native.patch;
      };
    };
  };

  libcSources = lib.mapAttrs' (
    version: path:
    lib.nameValuePair "libc_${lib.replaceStrings [ "." ] [ "_" ] version}" {
      package = "libc";
      inherit path;
    }
  ) rust-toolchain.libcSrcs;

  baseSources = lib.listToAttrs (
    map (entry: {
      name = entry.alias;
      value = {
        inherit (entry) package path;
      };
    }) rust-compat.entries
  );

  sources = libcSources // baseSources // patchedSources;
in
# Crate sources for rustPlatform, so never published.
lib.addMetaAttrs { hydraPlatforms = [ ]; } (
  pkgs.linkFarm "rust-crate-patches" (
    lib.mapAttrsToList (name: path: { inherit name path; }) (
      lib.mapAttrs (_: entry: entry.path) sources
    )
  )
)
// {
  inherit sources;

  entries = lib.mapAttrsToList (
    alias:
    {
      package,
      path,
    }:
    {
      inherit alias package path;
    }
  ) sources;
}
