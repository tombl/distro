# The porting shell brings each toolchain together with the same defaults it
# uses when building distro packages. Each Nix builder can still depend on
# just the compiler it needs.
#
# The stdenv keeps its own cc-wrapper; the SDK is built beside it so adopting
# the SDK cannot change any package's hash.
{
  pkgs,
  lib,
  platform,
  llvm-toolchain,
  go-toolchain,
  go-compat,
  zig-toolchain,
  lowland,
  rustPlatform,
  sysroot,
  busybox,
  vm-test,
}:

let
  triple = platform.targetTriple;
  rustTarget = platform.system.rust.rustcTargetSpec;
  testCrates = pkgs.rustPlatform.importCargoLock { lockFile = ./tests/rust-cc/Cargo.lock; };

  # Keep real module downloads and go.sum checks in the offline SDK test.
  # Serve the original module zips, never the port trees.
  testProxy = pkgs.linkFarm "sdk-go-test-proxy" (
    lib.concatMap (
      {
        escaped,
        version,
        upstream,
        zip,
        ...
      }:
      let
        prefix = "${escaped}/@v/${version}";
      in
      [
        {
          name = "${prefix}.zip";
          path = zip;
        }
        {
          name = "${prefix}.mod";
          path = "${upstream}/go.mod";
        }
        {
          name = "${prefix}.info";
          path = pkgs.writeText "info" (builtins.toJSON { Version = version; });
        }
      ]
    ) go-compat.prepared
  );

  # All target runners share one fresh, offline guest per executable.
  # Go discovers the runner by name on PATH.
  executor = pkgs.writeShellApplication {
    name = "lowland-exec";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.nodejs_26
    ];
    runtimeEnv.cli = "${lowland.package}/dist/cli/cli.js";
    text = builtins.readFile ./exec.sh;
  };
  runner = pkgs.linkFarm "sdk-runners" {
    "bin/lowland-exec" = lib.getExe executor;
    "bin/go_linux_wasm_exec" = lib.getExe executor;
  };

  # Use the same environment in the interactive shell and the sandboxed check.
  sdkEnv = {
    inherit (go-toolchain.targetGo) GOOS GOARCH;
    CGO_ENABLED = toString go-toolchain.targetGo.CGO_ENABLED;
    GOTOOLCHAIN = "local";
    ZIG_BUILD_TARGET = zig-toolchain.target;
    ZIG_WASM_LINUX_RUNNER = "lowland-exec";
    "CARGO_TARGET_${platform.system.rust.cargoEnvVarTarget}_RUNNER" = "lowland-exec";
    CMAKE_CROSSCOMPILING_EMULATOR = "lowland-exec";
    GOWASMPORTS = "${go-compat.ports}";
    # Otherwise Go embeds the immutable GOROOT in the APK payload.
    GOFLAGS = "-trimpath";
    WASM_MUSL_SYSROOT = "${sysroot}";
  };

  # Both drivers use the same config. The wasm-linux driver finds libc++ in
  # the sysroot, and libc++abi already includes the wasm unwinder.
  # `$`-prefixed options apply only when clang drives a link, matching the
  # stdenv's NIX_CFLAGS_LINK, so compile-only probes under -Werror never see
  # unused linker arguments.
  clangConfig = pkgs.writeText "${triple}.cfg" ''
    --target=${triple}
    --sysroot=${sysroot}
    ${toString platform.compilerFlags}
    ${lib.concatMapStringsSep "\n" (flag: "$-Wl,${flag}") platform.linkerFlags}
    # Keep store paths out of __FILE__ and debug info: binaries are destined
    # for a guest without /nix/store, and APK packaging rejects references.
    -ffile-prefix-map=${sysroot}=/usr
  '';

  # Configure scripts in the SDK cross-compile without flags. config.site runs
  # after option parsing, so an explicit --host still wins, but before the
  # host is canonicalised or any conftest is run on the build machine.
  configSite = pkgs.writeText "${triple}-config.site" ''
    if test -z "$host_alias"; then
      host_alias=${triple}
      ac_tool_prefix=${triple}-
    fi
    cross_compiling=yes
    # Static-only target: libtool otherwise tries to build shared libraries.
    : ''${enable_shared=no}
    . ${platform.configSite}
  '';

  wrapClang = driver: ''
    #!${pkgs.runtimeShell}
    exec ${llvm-toolchain}/bin/${driver} --config=${clangConfig} "$@"
  '';

  binutils = {
    ar = "llvm-ar";
    ranlib = "llvm-ranlib";
    nm = "llvm-nm";
    strip = "llvm-strip";
    objcopy = "llvm-objcopy";
    objdump = "llvm-objdump";
    readelf = "llvm-readelf";
    size = "llvm-size";
    strings = "llvm-strings";
    addr2line = "llvm-addr2line";
    "c++filt" = "llvm-cxxfilt";
    ld = "ld";
  };

  sdk =
    pkgs.runCommand "wasm-sdk"
      {
        passthru = {
          devShell = pkgs.mkShellNoCC {
            env = sdkEnv;
            packages = [
              sdk
              runner
              go-toolchain.package
              zig-toolchain.package
              rustPlatform.cargo
              rustPlatform.rustc
              pkgs.autoconf
              pkgs.automake
              pkgs.libtool
              pkgs.cmake
              pkgs.ninja
              pkgs.meson
            ];
          };

          checks = {
            runners = pkgs.runCommand "sdk-runners" {
              nativeBuildInputs = sdk.devShell.nativeBuildInputs;
              env = sdkEnv;
              passthru.ci.heavy = true;
            } (builtins.readFile ./tests/runners.sh);

            zig-build = pkgs.stdenvNoCC.mkDerivation {
              name = "sdk-zig-build";
              nativeBuildInputs = sdk.devShell.nativeBuildInputs ++ [ pkgs.wabt ];
              env = sdkEnv;
              fixtures = ./tests/zig;
              maxPages = builtins.div platform.defaultMaxMemory 65536;
              buildCommand = "bash ${./tests/zig/build.sh}";
            };
            zig-run = vm-test.installedTest {
              name = "sdk-zig";
              init = ./tests/zig/init.sh;
              contents = [
                busybox
                sdk.checks.zig-build
              ];
            };

            cargo-ports = import ./tests/cargo-ports.nix {
              inherit pkgs rustPlatform;
              target = rustTarget;
            };

            run = vm-test.installedTest {
              name = "sdk-run";
              init = ./tests/run-test.sh;
              contents = [
                busybox
                sdk.checks.build
                sdk.checks.cargo-ports
              ];
            };

            # The devshell's own inputs, so the check sees what porters see.
            build = pkgs.stdenvNoCC.mkDerivation {
              name = "sdk-build-test";
              nativeBuildInputs = sdk.devShell.nativeBuildInputs;
              env = sdkEnv;
              buildCommand = ''
                cp -r ${./tests} tests
                chmod -R u+w tests
                cd tests
                mkdir -p $out/usr/bin
                export HOME=$TMPDIR/home
                mkdir -p "$HOME"

                # build.rs runs on the builder. The binary that prints its
                # output runs under Linux on Wasm.
                export CARGO_NET_OFFLINE=true
                cargo new --bin --vcs none hello-rust
                cp build.rs hello-rust/
                cp hello.rs hello-rust/src/main.rs
                (
                  cd hello-rust
                  cargo build 2>&1 | tee build.log
                  if grep -q '^warning:' build.log; then exit 1; fi
                  cp Cargo.lock original.lock
                  cargo build --locked --release
                  cmp Cargo.lock original.lock
                )
                cp hello-rust/target/${rustTarget}/release/hello-rust $out/usr/bin/

                # cc-rs must use headers for the same platform as its Rust
                # caller, both in native tools and in programs for the guest.
                (
                  cd rust-cc
                  mkdir .cargo
                  cat > .cargo/config.toml <<EOF
                [source.crates-io]
                replace-with = "vendor"
                [source.vendor]
                directory = "${testCrates}"
                EOF
                  cargo run --frozen --target host-tuple
                  cargo build --frozen --release
                  cp target/${rustTarget}/release/rust-cc $out/usr/bin/
                )

                # A Go module with and without static C code.
                export GOPROXY=off
                mkdir hello-go
                cp hello.go hello-go/
                (
                  cd hello-go
                  go mod init example.org/hello-go
                  go build
                  cp hello-go $out/usr/bin/
                  CGO_ENABLED=1 go build -o $out/usr/bin/hello-cgo ../hello-cgo.go
                )

                (
                  cd go-ports
                  export GOPROXY=file://${testProxy}
                  CGO_ENABLED=1 go build -mod=readonly -o "$out/usr/bin/check-modules"
                  go mod verify
                  cmp go.mod ${./tests/go-ports/go.mod}
                  cmp go.sum ${./tests/go-ports/go.sum}
                )

                # The plain driver names and the cross-prefixed drivers can be
                # used interchangeably, including separate compilation and linking.
                clang -Werror -c hello.c -o hello-c.o
                $LD -r hello-c.o -o combined.o
                $CC -Werror -r combined.o -o partial.o
                $CC -Werror partial.o -o $out/usr/bin/hello-c
                # A native dependency's configure probe can inherit Cargo's
                # TARGET from cc-rs. Exercise the final compiler-rt lookup.
                clang -Werror --target=${rustTarget} hello.c -o $out/usr/bin/hello-c-rust-target
                clang++ -Werror -c hello.cc -o hello-cxx.o
                $CXX -Werror hello-cxx.o -o $out/usr/bin/hello-cxx

                # Exercise setjmp and C++ catch when code generation happens
                # in the linker. Both can link successfully and trap at runtime.
                clang -flto=thin -Wl,--fatal-warnings hello.c -o $out/usr/bin/hello-c-thinlto
                clang++ -flto -Wl,--fatal-warnings hello.cc -o $out/usr/bin/hello-cxx-lto

                # Keep every startup section. An unused reference to the generic
                # main symbol would break the three-argument Wasm entry point.
                clang -Wl,--fatal-warnings,--no-gc-sections hello-args.c -o $out/usr/bin/hello-args

                cmake -S . -B cmake-build -G Ninja
                cmake --build cmake-build
                cp cmake-build/hello-cmake cmake-build/hello-cmake-cxx $out/usr/bin/

                meson setup meson-build --cross-file ${triple}
                meson compile -C meson-build
                cp meson-build/hello-meson meson-build/hello-meson-cxx $out/usr/bin/

                # A release tarball as porters meet it, built both with no
                # flags and with the conventional --host. Only the debug info's
                # build directory may differ between the two.
                tar xf ${pkgs.hello.src}
                mkdir plain host
                (cd plain && ../hello-*/configure && make)
                (cd host && ../hello-*/configure --host=${triple} && make)
                $STRIP --strip-debug plain/hello host/hello
                cmp plain/hello host/hello
                cp plain/hello $out/usr/bin/hello
              '';
            };
          };
        };
      }
      ''
        mkdir -p $out/bin $out/share/cmake $out/share/meson/cross $out/nix-support

        cat > $out/bin/${triple}-cc <<'EOF'
        ${wrapClang "clang"}
        EOF
        cat > $out/bin/${triple}-c++ <<'EOF'
        ${wrapClang "clang++"}
        EOF
        chmod +x $out/bin/*
        ln -s ${triple}-cc $out/bin/${triple}-clang
        ln -s ${triple}-c++ $out/bin/${triple}-clang++
        ln -s ${triple}-cc $out/bin/clang
        ln -s ${triple}-c++ $out/bin/clang++

        ${lib.concatStrings (
          lib.mapAttrsToList (name: tool: ''
            ln -s ${llvm-toolchain}/bin/${tool} $out/bin/${triple}-${name}
          '') binutils
        )}

        # pkg-config must never fall back to the build machine's .pc files;
        # porters point PKG_CONFIG_PATH at their own guest dependencies.
        cat > $out/bin/${triple}-pkg-config <<'EOF'
        #!${pkgs.runtimeShell}
        export PKG_CONFIG_LIBDIR="''${PKG_CONFIG_LIBDIR-}"
        exec ${pkgs.pkg-config.pkg-config}/bin/pkg-config "$@"
        EOF
        chmod +x $out/bin/${triple}-pkg-config

        cp ${configSite} $out/share/config.site

        cat > $out/share/cmake/${triple}.cmake <<EOF
        set(CMAKE_SYSTEM_NAME Linux)
        set(CMAKE_SYSTEM_PROCESSOR wasm32)
        set(CMAKE_SYSROOT ${sysroot})
        set(CMAKE_C_COMPILER $out/bin/${triple}-cc)
        set(CMAKE_CXX_COMPILER $out/bin/${triple}-c++)
        set(CMAKE_AR $out/bin/${triple}-ar)
        set(CMAKE_RANLIB $out/bin/${triple}-ranlib)
        set(CMAKE_STRIP $out/bin/${triple}-strip)
        set(PKG_CONFIG_EXECUTABLE $out/bin/${triple}-pkg-config)
        set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
        set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
        set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
        set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
        set(BUILD_SHARED_LIBS OFF CACHE BOOL "")
        EOF

        # Found by name: `meson setup --cross-file ${triple}` searches
        # XDG_DATA_DIRS, which the setup hook extends.
        cat > $out/share/meson/cross/${triple} <<EOF
        [binaries]
        exe_wrapper = 'lowland-exec'
        c = '$out/bin/${triple}-cc'
        cpp = '$out/bin/${triple}-c++'
        ar = '$out/bin/${triple}-ar'
        strip = '$out/bin/${triple}-strip'
        pkg-config = '$out/bin/${triple}-pkg-config'

        [built-in options]
        default_library = 'static'
        b_staticpic = false

        [properties]
        needs_exe_wrapper = true

        [host_machine]
        system = 'linux'
        cpu_family = 'wasm32'
        cpu = 'wasm32'
        endian = 'little'
        EOF

        cat > $out/nix-support/setup-hook <<EOF
        export CC=${triple}-cc CXX=${triple}-c++ LD=${triple}-ld
        export AR=${triple}-ar RANLIB=${triple}-ranlib NM=${triple}-nm
        export STRIP=${triple}-strip OBJCOPY=${triple}-objcopy
        export OBJDUMP=${triple}-objdump READELF=${triple}-readelf
        export PKG_CONFIG=${triple}-pkg-config
        # Generators which run during the build need the build machine's
        # toolchain; autoconf macros and Meson look for these names.
        export CC_FOR_BUILD=${pkgs.stdenv.cc}/bin/cc
        export CXX_FOR_BUILD=${pkgs.stdenv.cc}/bin/c++
        export AR_FOR_BUILD=${pkgs.stdenv.cc.bintools}/bin/ar
        # cc-rs uses HOST_* for native build dependencies. Falling back to
        # CC can produce host objects compiled against the guest's headers.
        export HOST_CC=\$CC_FOR_BUILD HOST_CXX=\$CXX_FOR_BUILD HOST_AR=\$AR_FOR_BUILD
        export CONFIG_SITE=$out/share/config.site
        export CMAKE_TOOLCHAIN_FILE=$out/share/cmake/${triple}.cmake
        addToSearchPath XDG_DATA_DIRS $out/share
        EOF
      '';
in
sdk
