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
  opfsDiskWorker = callPackage ./opfs-disk-worker.nix { };
  assets = callPackage ./assets.nix { inherit opfsDiskWorker; };
  liveFiles = callPackage ./files.nix {
    inherit assets;
    bootMode = "live";
  };
  installedFiles = callPackage ./files.nix {
    inherit assets;
    bootMode = "installed";
  };
  rootfs = callPackage ./rootfs.nix { };
  bootFiles = callPackage ./boot-files.nix { inherit installedFiles; };

  # What assets.low.land/apk serves: every published package, plus the boot
  # files installed systems upgrade with `apk upgrade`.
  siteRepository = mkRepository {
    name = "repository";
    description = "tombl site demo repository";
    packages = repository.packageSet // {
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
    cp -r ${liveFiles}/. $out/

    # The EROFS image is immutable and served under its content hash. Its
    # manifest lets the browser range-stream it into the block device.
    sha=$(${pkgs.openssl}/bin/openssl dgst -sha256 -r ${rootfs} | awk '{ print $1 }')
    cp ${rootfs} $out/rootfs-''${sha}.erofs
    size=$(wc -c < ${rootfs})
    printf '{"sha":"%s","size":%s}' "$sha" "$size" > $out/rootfs.erofs.json

    cp ${./src/scripts/service-worker.js} $out/service-worker.js
    cp ${./public/_headers} $out/_headers
    # The hosting provider rejects individual assets larger than 25 MB.
    rootfs_bytes=$(wc -c < $out/rootfs-''${sha}.erofs)
    if [ "$rootfs_bytes" -gt 25000000 ]; then
      echo "site rootfs is $rootfs_bytes bytes; hosting limit is 25000000" >&2
      exit 1
    fi

    runHook postInstall
  '';
  passthru = {
    inherit
      assets
      bootFiles
      installedFiles
      liveFiles
      opfsDiskWorker
      rootfs
      ;
    repository = siteRepository;
  };
}
