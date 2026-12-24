# Exact-version compatibility sources shared by the Rust CLI matrix. rustix
# remains on its libc backend; linux-raw-sys supplies UAPI types and numbers,
# never a WebAssembly raw-syscall implementation.
{
  fetchCrateSource,
  lib,
  pkgs,
  linux,
  llvm-toolchain-unwrapped,
}:

let
  generatorSource = pkgs.fetchFromGitHub {
    owner = "sunfishcode";
    repo = "linux-raw-sys";
    rev = "0e2918cf3e366d9c923d4ca05f169b49d826db56";
    hash = "sha256-2wS3j8019y7RJMbTmKsxu6alzHfX6yAtsYZy3YkSiFk=";
  };

  linuxRawSysUpstream = {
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
    "1.2.1" = fetchCrateSource {
      name = "mio";
      version = "1.2.1";
      hash = "sha256-Ar0K9xxntHMBDLvGBxXugVZFpNyUKJkRH0lLS3N9b9o=";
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

  mkLinuxRawSys =
    version:
    pkgs.runCommand "linux-raw-sys-${version}-wasm32-linux"
      {
        nativeBuildInputs = [
          generator
          pkgs.gnumake
          pkgs.patch
          pkgs.rustfmt
        ];
      }
      ''
        cp -r ${generatorSource} generator-source
        chmod -R u+w generator-source
        # The generator only runs `make headers_install` in the kernel's tree.
        # Give it the installed headers, whose store path depends on their
        # contents alone. With the kernel's source here, every kernel update
        # would change the Rust toolchain, and with it the Rust seed.
        mkdir generator-source/gen/linux
        printf 'headers_install:\n\tcp -r --no-preserve=mode %s/. $(INSTALL_HDR_PATH)\n' \
          ${linux.headers} > generator-source/gen/linux/Makefile
        (cd generator-source/gen && ${generator}/bin/gen)

        general=generator-source/src/wasm32/general.rs
        # Clang reports a macro to the generator even when the header undefines it
        # later, as the kernel's does for the memory syscalls it lacks.
        sed -n 's/^#undef \(__NR[0-9A-Za-z_]*\)$/\1/p' ${linux.headers}/include/asm/unistd.h |
          while read -r name; do sed -i "/^pub const $name:/d" "$general"; done
        grep -Fqx 'pub const __NR_clone: u32 = 220;' "$general"
        grep -Fqx 'pub const __NR_futex_time64: u32 = 422;' "$general"
        grep -Fqx 'pub const __NR_set_thread_area: u32 = 244;' "$general"
        grep -Fqx 'pub const __NR_wasm_get_args: u32 = 245;' "$general"
        if grep -Eq '^pub const __NR_(mmap|munmap|brk):' "$general"; then
          echo "wasm32 Linux UAPI unexpectedly exposes an unsupported memory syscall" >&2
          exit 1
        fi

        cp -r ${linuxRawSysUpstream.${version}} $out
        chmod -R u+w $out
        patch -p1 -d $out < ${./linux-raw-sys-lib.patch}
        mkdir $out/src/wasm32
        cp generator-source/src/wasm32/*.rs $out/src/wasm32/
        cp ${./wasm32-ioctl.rs} $out/src/wasm32/ioctl.rs

        # The generator patch is the single source of truth for the supported
        # module set. Publish every binding it emitted for the Lowland target.
        for module_path in generator-source/src/wasm32/*.rs; do
          test -s "$module_path"
          module=''${module_path##*/}
          module=''${module%.rs}
          printf '%s\n' \
            "#[cfg(feature = \"$module\")]" \
            '#[cfg(all(' \
            '    target_arch = "wasm32",' \
            '    target_os = "linux",' \
            '    target_env = "musl",' \
            '    target_vendor = "unknown",' \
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
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${rustixUpstream.${version}} $out
        chmod -R u+w $out
        patch -p1 -d $out < ${./rustix-wasm32-linux.patch}
      '';

  rustix = lib.mapAttrs (version: _: mkRustix version) rustixUpstream;

  mkMio =
    version:
    pkgs.runCommand "mio-${version}-wasm32-linux"
      {
        nativeBuildInputs = [ pkgs.patch ];
      }
      ''
        cp -r ${mioUpstream.${version}} $out
        chmod -R u+w $out
        patch -p1 -d $out < ${./mio-wasm32-linux.patch}
      '';

  mio = lib.mapAttrs (version: _: mkMio version) mioUpstream;
in
# `nix build .#rust-compat` builds the generated linux-raw-sys; the rest of the
# catalog hangs off it.
# Crate sources for rustPlatform, so never published.
lib.addMetaAttrs { hydraPlatforms = [ ]; } linuxRawSys."0.12.1"
// {
  inherit
    generator
    linuxRawSys
    mio
    rustix
    ;

  entries = [
    {
      alias = "linux_raw_sys_0_11";
      package = "linux-raw-sys";
      path = linuxRawSys."0.11.0";
    }
    {
      alias = "linux_raw_sys_0_12";
      package = "linux-raw-sys";
      path = linuxRawSys."0.12.1";
    }
    {
      alias = "rustix_1_1_2";
      package = "rustix";
      path = rustix."1.1.2";
    }
    {
      alias = "rustix_1_1_3";
      package = "rustix";
      path = rustix."1.1.3";
    }
    {
      alias = "rustix_1_1_4";
      package = "rustix";
      path = rustix."1.1.4";
    }
    {
      alias = "mio_1_1_1";
      package = "mio";
      path = mio."1.1.1";
    }
    {
      alias = "mio_1_2_0";
      package = "mio";
      path = mio."1.2.0";
    }
    {
      alias = "mio_1_2_1";
      package = "mio";
      path = mio."1.2.1";
    }
  ];
}
