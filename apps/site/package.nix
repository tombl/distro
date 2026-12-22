# The low.land deployment: the live site's static files plus its immutable
# root filesystem. The installed site's files ship separately as the
# lowland-boot APK, published with the distro's packages in the site's
# repository.
{
  callPackage,
  mkRepository,
  pkgs,
  repository,
}:

let
  files = callPackage ./files.nix { };
  display = callPackage ./src/display/build.nix { };
  windows = callPackage ./src/windows/packages.nix { inherit display; };
  workspace = callPackage ./workspace.nix { };
  sessionPackages =
    (pkgs.lib.filterAttrs (key: pkg: key != "installer" && pkgs.lib.isDerivation pkg) windows)
    // {
      lowland-workspace = workspace;
    };
  rootfs = callPackage ./rootfs.nix {
    inherit sessionPackages;
    inherit (windows) installer;
  };
  bootFiles = callPackage ./boot-files.nix { inherit files; };

  # What assets.low.land/apk serves: every published package, plus the boot
  # files installed systems upgrade with `apk upgrade`.
  siteRepository = mkRepository {
    name = "repository";
    description = "tombl site demo repository";
    packages =
      repository.packageSet
      // sessionPackages
      // {
        lowland-boot = bootFiles;
      };
  };
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "site";
  version = "0.0.0";
  dontUnpack = true;

  installPhase = ''
    runHook preInstall

    mkdir -p $out
    cp -r ${files}/. $out/

    ${pkgs.nodejs_26}/bin/node ${./scripts/image.ts} ${rootfs} "$out"

    # The hosting provider rejects individual assets larger than 25 MB.
    rootfs_bytes=$(wc -c < ${rootfs})
    if [ "$rootfs_bytes" -gt 25000000 ]; then
      echo "site rootfs is $rootfs_bytes bytes; hosting limit is 25000000" >&2
      exit 1
    fi

    runHook postInstall
  '';
  passthru = {
    inherit
      display
      windows
      workspace
      sessionPackages
      ;
    inherit
      bootFiles
      files
      rootfs
      ;
    repository = siteRepository;
  };
}
