{ lib }:

rec {
  targetTriple = "wasm32-unknown-linux-musl";
  multiarchTriple = "wasm32-linux-musl";
  apkArch = "wasm32";

  # The elaborated nixpkgs platform used as the stdenv's host platform. The
  # kernel is Linux but the executable format is not ELF; getting that right
  # makes nixpkgs skip its ELF machinery (rpaths, patchelf, strip-by-default).
  # elaborate always derives `parsed` from `config`, so the format is
  # corrected after the fact.
  system =
    lib.recursiveUpdate
      (lib.systems.elaborate {
        config = targetTriple;
        # Rust's WALI target already uses vendor "unknown" with a different
        # C ABI. Keep the Clang and Nix platform name independent of Rust.
        rust.rustcTargetSpec = "wasm32-lowland-linux-musl";
        rust.platform = {
          arch = "wasm32";
          vendor = "lowland";
          os = "linux";
          env = "musl";
        };
        isStatic = true;
        hasSharedLibraries = false;
      })
      {
        parsed.kernel.execFormat = lib.systems.parse.execFormats.wasm;
        isElf = false;
      };

  # Autoconf answers for probes that lie under cross-compilation: AC_FUNC_MMAP
  # hard-codes yes for linux hosts though wasm has no mmap, and musl's static
  # dlopen stub links though dynamic loading can never work, so configures
  # enable code paths that fail at compile time or runtime. A site file states
  # the platform truth once for every port, whether built by the stdenv or the
  # SDK.
  configSite = ./config.site;
}
