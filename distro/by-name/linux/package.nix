# The kernel is a build-platform artifact: a wasm blob and headers. The
# JavaScript host library is packages/lowland. This derivation uses explicit tools because kbuild drives its own
# cross setup rather than the wasm stdenv.
{
  pkgs,
  lib,
  debug,
  llvm-toolchain-unwrapped,
  # Whether to build the drivers for lowland's gpuDevice() and inputDevices().
  display ? false,
  src ? pkgs.fetchFromGitHub {
    passthru.commitDate = "2026-12-25";
    owner = "tombl";
    repo = "linux";
    rev = "111fafc4b78099d84113becebcccff5c73eef208";
    hash = "sha256-i0V/4cESNRisdKA/A/YOC0FwgFP+BB6IXNPfhY2RGhk=";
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
    pkgs.binaryen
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
    # IP_PNP_DHCP lets a guest get its address with ip=dhcp.
    # INOTIFY_USER lets programs wait for changes to files.
    bash scripts/config --enable IP_PNP_DHCP --enable INOTIFY_USER ${
      lib.optionalString (!debug) "--enable WASM_OPT"
    }
    # The text console would draw over what programs show.
    ${lib.optionalString display ''
      bash scripts/config --enable VIRTIO_MENU --enable DRM --enable DRM_VIRTIO_GPU \
        --enable FB --disable FRAMEBUFFER_CONSOLE --enable UDMABUF \
        --enable INPUT --enable INPUT_EVDEV --enable VIRTIO_INPUT \
        --disable INPUT_KEYBOARD --disable INPUT_MOUSE
    ''}
    make olddefconfig
    # Kconfig drops an option without an error when it can't be set.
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

  # Delivered as vmlinux.wasm by lowland/machine and the site, not as an APK.
  meta.hydraPlatforms = [ ];
}
