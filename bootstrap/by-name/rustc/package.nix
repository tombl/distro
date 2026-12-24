# rustc as a guest program, with the guest's standard library. It is the same
# patched source as rustc-wasm-linux, which compiles it, and says it is the
# same version: rustc reads only libraries of its own version, and
# rust-toolchain's are built by rustc-wasm-linux.
#
# It is one static executable with LLVM's WebAssembly backend, and links
# programs with the guest's clang. Bootstrap can't build that, so this is a
# plain cargo build of rustc-main.
{
  callPackage,
  lib,
  platform,
  rust-toolchain,
  rustPlatform,
  rustc-wasm-linux,
}:

let
  llvm = callPackage ./llvm.nix { };
  inherit (platform) targetTriple;
in
rustPlatform.buildRustPackage {
  pname = "rustc";
  inherit (rustc-wasm-linux) version src;
  patches = rustc-wasm-linux.patches ++ [ ./rustdoc.patch ];

  unpackCmd = ''
    tar -xJf $curSrc --exclude=rustc-${rustc-wasm-linux.version}-src/src/llvm-project \
      --exclude=rustc-${rustc-wasm-linux.version}-src/src/gcc --exclude=rustc-${rustc-wasm-linux.version}-src/tests
    # The compiler's documentation includes these.
    tar -xJf $curSrc rustc-${rustc-wasm-linux.version}-src/tests/ui/attributes/doc_examples
  '';
  cargoVendorDir = "vendor";

  # rustc holds a whole crate in memory; the largest seen took about 1 GiB.
  maxMemory = 4 * 1024 * 1024 * 1024;

  cargoBuildFlags = [
    "--package"
    "rustc-main"
  ];
  buildFeatures = [ "llvm" ];
  doCheck = false;

  RUSTFLAGS = [
    # As bootstrap builds rustc: `rustc --help | head` ends quietly.
    "-Zon-broken-pipe=kill"
    "--cap-lints=warn"
    # LLVM is C++, and rustc links with the C driver.
    "-Clink-arg=${llvm}/lib/cxa-thread-atexit.o"
    "-Clink-arg=-lc++abi"
    "-Clink-arg=-lclang_rt.builtins"
  ];

  env = {
    RUSTC_BOOTSTRAP = 1;
    LLVM_CONFIG = "${llvm}/bin/llvm-config";
    LLVM_USE_LIBCXX = 1;
    # The build script clears it for llvm-config, as bootstrap asks it to.
    REAL_LIBRARY_PATH_VAR = "LD_LIBRARY_PATH";
    CFG_COMPILER_HOST_TRIPLE = targetTriple;
    CFG_DEFAULT_CODEGEN_BACKEND = "llvm";
    CFG_LIBDIR_RELATIVE = "lib";
    CFG_RELEASE_CHANNEL = "nightly";
    RUSTC_INSTALL_BINDIR = "bin";
    # Where rustdoc links to for the standard library.
    DOC_RUST_LANG_ORG_CHANNEL = "https://doc.rust-lang.org/nightly";
  };

  # rustc-wasm-linux says what the guest's compiler has to call itself.
  preBuild = ''
    version() { rustc --version --verbose | sed -n "s/^$1: //p"; }
    export CFG_VERSION="$(rustc --version | sed 's/^rustc //')"
    export CFG_RELEASE="$(version release)" CFG_VER_HASH="$(version commit-hash)"
    export CFG_VER_DATE="$(version commit-date)"

    # rust-crate-patches has no port of the 0.2.183 in Cargo.lock.
    cargo update --offline --package libc --precise 0.2.186
  '';

  # A library's metadata must stay, so strip only the program.
  dontStripWasm = true;
  installPhase = ''
    runHook preInstall
    install -Dm755 target/${targetTriple}/release/rustc-main $out/usr/bin/rustc
    llvm-strip --strip-debug $out/usr/bin/rustc
    ln -s rustc $out/usr/bin/rustdoc
    mkdir -p $out/usr/lib
    cp -r ${rust-toolchain}/lib/rustlib $out/usr/lib/
    runHook postInstall
  '';

  passthru = { inherit llvm; };

  meta = {
    description = "Rust compiler and standard library for the guest";
    license = [
      lib.licenses.mit
      lib.licenses.asl20
      # The fonts in rustdoc's pages.
      lib.licenses.ofl
    ];
    # Only in the Rust seed so far.
    hydraPlatforms = [ ];
  };
}
