# The kernel is a build-platform artifact: a wasm blob and headers. The
# JavaScript host library is packages/lowland. This derivation uses explicit tools because kbuild drives its own
# cross setup rather than the wasm stdenv.
{
  pkgs,
  lib,
  debug,
  llvm-toolchain-unwrapped,
  busybox,
  vm-test,
  src ? pkgs.fetchFromGitHub {
    passthru.commitDate = "2026-12-25";
    owner = "tombl";
    repo = "linux";
    rev = "6ef2b9e4596d995d50d86947c4df8355ea8b371f";
    hash = "sha256-tAZE8wIBxM+rdHOftkq753p+tePwFyOYp6U8u1KovgU=";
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

    # Mounts compressed images in the guest kernel and compares them with an
    # uncompressed one. Big physical clusters decompress to several pages,
    # and 256 KiB ones also span several pages of compressed data even with
    # 64 KiB pages; both take LZ4 off its single-page path, which needs
    # vmap() with an MMU and contiguous buffers without one.
    tests.erofs = vm-test.installedTest {
      name = "linux-erofs";
      init = ./erofs-test.sh;
      contents = [ busybox ];
      # One global decompression buffer per CPU.
      cpus = 2;
      disks =
        let
          images =
            pkgs.runCommand "erofs-compressed-images"
              {
                nativeBuildInputs = [ pkgs.erofs-utils ];
              }
              ''
                mkdir -p tree/nested $out
                seq 1 500000 >tree/numbers
                # Long runs decompress to megabytes from one physical cluster.
                head -c 16777216 /dev/zero >tree/zeros
                # Incompressible data is kept in uncompressed extents.
                LC_ALL=C awk 'BEGIN {
                  srand(1)
                  for (i = 0; i < 262144; i++) printf "%c", int(rand() * 256)
                }' >tree/random
                printf 'hello\n' >tree/nested/hello
                : >tree/empty
                ln -s nested/hello tree/link

                build() {
                  mkfs.erofs "$@" --all-root -T0 -U clear -x-1 tree
                }
                build $out/plain.img
                build -zlz4 $out/lz4.img
                build -zlz4 -C262144 $out/lz4-pcluster.img
                build -zlz4hc,12 -C65536 -Eztailpacking $out/lz4hc-tailpacking.img
                build -zdeflate,level=9 -C65536 -Eztailpacking $out/deflate.img
                build -zlzma -C65536 $out/lzma.img
              '';
        in
        # The order the guest script expects, starting at /dev/vdb.
        map (name: "${images}/${name}.img") [
          "plain"
          "lz4"
          "lz4hc-tailpacking"
          "deflate"
          "lzma"
          "lz4-pcluster"
        ];
    };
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

  # Delivered as vmlinux.wasm by lowland/machine and the site, not as an APK.
  meta.hydraPlatforms = [ ];
}
