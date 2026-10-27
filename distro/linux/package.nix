# The kernel is a build-platform artifact: a wasm blob and headers. The
# JavaScript host library lives in the repository's @lowland/kernel workspace
# package. This derivation uses explicit tools because kbuild drives its own
# cross setup rather than the wasm stdenv.
{
  pkgs,
  lib,
  debug,
  llvm-toolchain-unwrapped,
  src ? pkgs.fetchFromGitHub {
    owner = "tombl";
    repo = "linux";
    rev = "ee14437cd16843308b58340504f11b1f3420d5af";
    hash = "sha256-yYv8jFAkXV+fVsQpiCSBLw0qK1NBpWt826bFRdYxMqE=";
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
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "linux";
  version = "0.0.0";
  inherit src;

  passthru = {
    headers = pkgs.stdenvNoCC.mkDerivation headerAttrs;

    # In CI, make the store path depend on the recipe as well as the hash.
    # An old cached output could otherwise hide a change to the UAPI.
    checks.headers = pkgs.testers.invalidateFetcherByDrvHash pkgs.stdenvNoCC.mkDerivation headerAttrs;
  };

  # The output is wasm: nixpkgs' fixup would strip nothing.
  dontFixup = true;

  nativeBuildInputs = [
    llvm-toolchain-unwrapped
    pkgs.bc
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
