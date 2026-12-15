# Compile the inputs for the SDK suite independently of programs.test.ts.
# Only the native runner integration exercises the CLI during this build.
{
  pkgs,
  lib,
  platform,
  go-compat,
  rustPlatform,
  triple,
  buildTools,
  runner,
  sdkEnv,
}:
let
  sources = lib.fileset.toSource {
    root = ./tests;
    fileset = lib.fileset.difference ./tests (
      lib.fileset.unions [
        ./tests/zig
        ./tests/cargo-ports.nix
        ./tests/cargo-ports.sh
        ./tests/runners.sh
      ]
    );
  };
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

in
{
  runners = pkgs.runCommand "sdk-runners" {
    nativeBuildInputs = buildTools ++ [ runner ];
    env = sdkEnv;
    passthru.ci.heavy = true;
  } (builtins.readFile ./tests/runners.sh);

  zig-build = pkgs.stdenvNoCC.mkDerivation {
    name = "sdk-zig-build";
    nativeBuildInputs = buildTools ++ [ pkgs.wabt ];
    env = sdkEnv;
    fixtures = ./tests/zig;
    maxPages = builtins.div platform.defaultMaxMemory 65536;
    buildCommand = "bash ${./tests/zig/build.sh}";
  };

  cargo-ports = import ./tests/cargo-ports.nix {
    inherit pkgs rustPlatform;
    target = rustTarget;
  };

  build = pkgs.stdenvNoCC.mkDerivation {
    name = "sdk-build-test";
    nativeBuildInputs = buildTools;
    env = sdkEnv;
    buildCommand = ''
      cp -r ${sources} tests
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
}
