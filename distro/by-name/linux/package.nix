# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
#
# The kernel is a build-platform artifact: a wasm blob and headers. The
# JavaScript host library is packages/lowland. This derivation uses explicit tools because kbuild drives its own
# cross setup rather than the wasm stdenv.
{
  pkgs,
  lib,
  debug,
  llvm-toolchain-unwrapped,
  src ? pkgs.fetchFromGitHub {
    passthru.commitDate = "2026-12-31";
    owner = "tombl";
    repo = "linux";
    rev = "263e7847df053823916f2321ce14535153ea92d5";
    hash = "sha256-loluiMQ74DeupFX+1KgeCecn7afgRbQmFmJs+L1tFO4=";
  },
}:

let
  # A kernel-only bump should keep the sysroot and its consumers cached.
  headerAttrs = {
    pname = "linux-headers";
    version = "0.0.0";
    inherit src;

    outputHashMode = "recursive";
    outputHashAlgo = "sha256";
    outputHash = "sha256-3N4tqkvk2stD5MOAOeMCBId0MPSr0jqwbKbn8+Marh0=";

    dontFixup = true;

    nativeBuildInputs = [
      pkgs.gnumake
      pkgs.perl
      pkgs.rsync
    ];

    buildPhase = ''
      runHook preBuild
      make -j$NIX_BUILD_CORES HOSTCC=${pkgs.llvmPackages_22.clang}/bin/clang \
        headers_install INSTALL_HDR_PATH=$out
      runHook postBuild
    '';

    installPhase = "runHook preInstall; runHook postInstall";
  };

  # nixpkgs has 133, whose wasm-opt deletes every memory barrier of the kernel.
  # Use pkgs.binaryen again when it is 134 or later.
  binaryen = pkgs.binaryen.overrideAttrs {
    version = "134.a";
    src = pkgs.fetchFromGitHub {
      owner = "WebAssembly";
      repo = "binaryen";
      rev = "version_134.a";
      hash = "sha256-ilO9KIoYZH95rt6CZeh2CVG7MTcseTwb29MkeuHsaQs=";
    };
    doCheck = false; # nixpkgs patches 133's tests, and the patch fails on 134
  };
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "linux";
  version = "0.0.0";
  inherit src;

  passthru = {
    headers = pkgs.stdenvNoCC.mkDerivation headerAttrs;

    # In CI, make the store path depend on the recipe as well as the hash.
    # An old cached output could otherwise hide a change to the UAPI.
    tests.headers = pkgs.testers.invalidateFetcherByDrvHash pkgs.stdenvNoCC.mkDerivation headerAttrs;
  };

  # The output is wasm: nixpkgs' fixup would strip nothing.
  dontFixup = true;

  # Use the pin for /proc/version and the built-in cpio. GitHub tarballs
  # have no commit timestamp once imported into the Nix store.
  env.KBUILD_BUILD_USER = "nixbld";
  env.KBUILD_BUILD_HOST = "localhost";
  env.KBUILD_BUILD_VERSION = builtins.substring 0 8 (src.rev or "1");
  env.KBUILD_BUILD_TIMESTAMP = src.commitDate or "1970-01-01";

  nativeBuildInputs = [
    llvm-toolchain-unwrapped
    pkgs.bc
    binaryen
    pkgs.bison
    pkgs.findutils
    pkgs.flex
    pkgs.gnumake
    pkgs.perl
    pkgs.wabt
  ];

  buildPhase = ''
    runHook preBuild

    make() {
      command make -j$NIX_BUILD_CORES HOSTCC=${pkgs.llvmPackages_22.clang}/bin/clang "$@"
    }

    make mrproper
    mkdir -p $out

    make defconfig ${lib.optionalString debug "debug.config"}

    # Optional features are chosen here, not in the kernel's defconfig.
    # BINFMT_MISC starts programs for other CPUs by name, with an emulator.
    bash scripts/config --enable BINFMT_MISC
    # IP_PNP_DHCP lets a guest get its address with ip=dhcp.
    # INOTIFY_USER lets programs wait for changes to files.
    # VT is for text on a display, HID_SUPPORT for devices such as Bluetooth
    # keyboards, and the XZ_DEC filters for programs built for other CPUs.
    # WASM_OPT makes the image almost a fifth smaller, and can't be set in debug builds.
    bash scripts/config --enable IP_PNP_DHCP --enable INOTIFY_USER \
      --disable VT --disable HID_SUPPORT \
      --disable XZ_DEC_X86 --disable XZ_DEC_POWERPC --disable XZ_DEC_ARM \
      --disable XZ_DEC_ARMTHUMB --disable XZ_DEC_ARM64 --disable XZ_DEC_SPARC \
      --disable XZ_DEC_RISCV ${lib.optionalString (!debug) "--enable WASM_OPT"}
    make olddefconfig
    ${lib.optionalString (!debug) ''
      grep -qx CONFIG_WASM_OPT=y .config || { echo "error: .config lacks CONFIG_WASM_OPT=y" >&2; exit 1; }
    ''}

    make vmlinux.wasm${
      # Kbuild accepts flags for individual host tools. Only usr/gen_init_cpio
      # needs a compatibility header on Darwin.
      lib.optionalString pkgs.stdenv.buildPlatform.isDarwin
        " 'HOSTCFLAGS_gen_init_cpio.o=-include ${./gen-init-cpio-darwin.h}'"
    }

    cp vmlinux.wasm $out/

    runHook postBuild
  '';

  installPhase = "runHook preInstall; runHook postInstall";
}
