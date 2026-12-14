# Exact-version compatibility sources shared by the SDK and distro. rustix
# remains on its libc backend; linux-raw-sys supplies UAPI types and numbers,
# never a WebAssembly raw-syscall implementation.
{
  lib,
  pkgs,
  linux,
  llvm-toolchain-unwrapped,
}:

let
  fetchCrateSource = import ../rust-crate-source.nix { inherit pkgs; };

  generatorSource = pkgs.fetchFromGitHub {
    owner = "sunfishcode";
    repo = "linux-raw-sys";
    rev = "0e2918cf3e366d9c923d4ca05f169b49d826db56";
    hash = "sha256-2wS3j8019y7RJMbTmKsxu6alzHfX6yAtsYZy3YkSiFk=";
  };

  linuxRawSysUpstream = {
    "0.4.15" = fetchCrateSource {
      name = "linux-raw-sys";
      version = "0.4.15";
      hash = "sha256-0mxS29MtzPLRDKx3Jfjq5SlohftXA7Jh99Cgc57IB6s=";
    };
    "0.11.0" = fetchCrateSource {
      name = "linux-raw-sys";
      version = "0.11.0";
      hash = "sha256-3x08O1PaZM9XYEgic6mOV1xlGmfux/d9+WtbZC3o8Dk=";
    };
    "0.12.1" = fetchCrateSource {
      name = "linux-raw-sys";
      version = "0.12.1";
      hash = "sha256-MqZpSeAw2gDox9RDSyUWcKkVVvQUSUHTdFJ2nCXVilM=";
    };
  };

  rustixUpstream = {
    "0.38.44" = fetchCrateSource {
      name = "rustix";
      version = "0.38.44";
      hash = "sha256-/bW8GuK6pZGADfFsnKeGGb9lwEiLQblszsXREiDYwVQ=";
    };
    "1.1.2" = fetchCrateSource {
      name = "rustix";
      version = "1.1.2";
      hash = "sha256-zRX4osVVGoTVbv3BzQSQieQJrBmjBy1QN6F/1wcZ/z4=";
    };
    "1.1.3" = fetchCrateSource {
      name = "rustix";
      version = "1.1.3";
      hash = "sha256-FGyeJHzMGAwfYWFUM4aMmfPeOuJWowpDtJ9nwtkXHzQ=";
    };
    "1.1.4" = fetchCrateSource {
      name = "rustix";
      version = "1.1.4";
      hash = "sha256-tv5FZblRi4PvT5G7R84pYgyoKL0yy35AjwBi6ZMLoZA=";
    };
  };

  mioUpstream = {
    "1.1.1" = fetchCrateSource {
      name = "mio";
      version = "1.1.1";
      hash = "sha256-ppvKsK1HJxoCNNlCKxMYBr85aAIeXckyjK8tTNWFV/w=";
    };
    "1.2.0" = fetchCrateSource {
      name = "mio";
      version = "1.2.0";
      hash = "sha256-ULflsnqgKnS6yMPyP0SPjYf/EfktOqwabtNp7gjMVsE=";
    };
  };

  generator = pkgs.rustPlatform.buildRustPackage {
    pname = "linux-raw-sys-wasm-generator";
    version = "0.12.1";
    src = generatorSource;
    patches = [ ./linux-raw-sys-generator.patch ];
    cargoRoot = "gen";
    buildAndTestSubdir = "gen";
    cargoLock.lockFile = ./generator-Cargo.lock;
    postPatch = "cp ${./generator-Cargo.lock} gen/Cargo.lock";
    nativeBuildInputs = [ llvm-toolchain-unwrapped ];
    LIBCLANG_PATH = "${llvm-toolchain-unwrapped}/lib";
  };

  # Generate the target bindings once, independently of the consuming crate.
  bindings =
    pkgs.runCommand "linux-raw-sys-wasm32-bindings"
      {
        nativeBuildInputs = [
          generator
          # Linux headers_install builds host helpers; use the build-platform
          # clang with its host sysroot. Bindgen itself is linked to the
          # patched libclang through the generator derivation above.
          pkgs.clang
          pkgs.gnumake
          pkgs.rsync
          pkgs.rustfmt
        ];
      }
      ''
        cp -r ${generatorSource} generator-source
        chmod -R u+w generator-source
        cp -r ${linux.src} generator-source/gen/linux
        chmod -R u+w generator-source/gen/linux
        (cd generator-source/gen && ${generator}/bin/gen)

        general=generator-source/src/wasm32/general.rs
        grep -Fqx 'pub const __NR_clone: u32 = 220;' "$general"
        grep -Fqx 'pub const __NR_futex_time64: u32 = 422;' "$general"
        grep -Fqx 'pub const __NR_set_thread_area: u32 = 244;' "$general"
        grep -Fqx 'pub const __NR_wasm_get_args: u32 = 245;' "$general"
        if grep -Eq '^pub const __NR_(mmap|munmap|brk):' "$general"; then
          echo "wasm32 Linux UAPI unexpectedly exposes an unsupported memory syscall" >&2
          exit 1
        fi

        mkdir "$out"
        cp generator-source/src/wasm32/*.rs "$out/"
        cp ${./wasm32-ioctl.rs} "$out/ioctl.rs"
      '';

  mkLinuxRawSys =
    version:
    pkgs.runCommand "linux-raw-sys-${version}-wasm32-linux"
      {
        inherit (linuxRawSysUpstream.${version}) passthru;
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${linuxRawSysUpstream.${version}} $out
        chmod -R u+w $out
        # The 0.4 series uses a single c_char definition across all targets.
        ${lib.optionalString (lib.versionAtLeast version "0.11") ''
          patch --fuzz=0 -p1 -d $out < ${./linux-raw-sys-lib.patch}
        ''}
        mkdir $out/src/wasm32

        # Earlier crate releases expose a smaller set of features.
        for module_path in ${bindings}/*.rs; do
          test -s "$module_path"
          module=''${module_path##*/}
          module=''${module%.rs}
          grep -q "^$module =" "$out/Cargo.toml" || continue
          cp "$module_path" "$out/src/wasm32/"
          printf '%s\n' \
            "#[cfg(feature = \"$module\")]" \
            '#[cfg(all(' \
            '    target_arch = "wasm32",' \
            '    target_os = "linux",' \
            '    target_env = "musl",' \
            '    target_vendor = "lowland",' \
            '))]' \
            "#[path = \"wasm32/$module.rs\"]" \
            "pub mod $module;" \
            >> $out/src/lib.rs
        done
      '';

  linuxRawSys = lib.mapAttrs (version: _: mkLinuxRawSys version) linuxRawSysUpstream;

  mkRustix =
    version:
    pkgs.runCommand "rustix-${version}-wasm32-linux"
      {
        inherit (rustixUpstream.${version}) passthru;
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${rustixUpstream.${version}} $out
        chmod -R u+w $out
        patch --fuzz=0 -p1 -d $out < ${./rustix-ioctl.patch}
        ${lib.optionalString (lib.versionAtLeast version "1") ''
          patch --fuzz=0 -p1 -d $out < ${./rustix-wasm32-linux.patch}
        ''}
      '';

  rustix = lib.mapAttrs (version: _: mkRustix version) rustixUpstream;

  mkMio =
    version:
    pkgs.runCommand "mio-${version}-wasm32-linux"
      {
        inherit (mioUpstream.${version}) passthru;
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${mioUpstream.${version}} $out
        chmod -R u+w $out
        patch -p1 -d $out < ${./mio-wasm32-linux.patch}
      '';

  mio = lib.mapAttrs (version: _: mkMio version) mioUpstream;
in
{
  inherit
    generator
    linuxRawSys
    mio
    rustix
    ;

  package = linuxRawSys."0.12.1";
  recurseForDerivations = true;
}
