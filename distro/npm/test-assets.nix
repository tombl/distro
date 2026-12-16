{
  age,
  apk-tools-host,
  basic-init,
  busybox,
  caddy,
  fzf,
  lib,
  lowland,
  mkImage,
  pkgs,
  repository,
  restic,
  runner,
  sdk,
  shfmt,
  site,
  stdenv,
  vm-test,
  yq,
}:

# The fixed layout behind $LOWLAND_TEST_ASSETS (scripts/test-assets.ts). The
# whole set is `nix build .#test-assets`, which is what tests build for
# themselves outside Nix. Each check instead gets `select [ ... ]`, a link farm
# of only the names it reads, so it reruns only when those assets change.
#
# The VM test suites in scripts/test-suites.json read the same layout. Each
# suite's assets are `suites.<name>`, built by scripts/test-vm.ts or copied
# out of Nix once and then used without it. Their images exist only for those
# suites, so they stay out of the default set.

let
  test-program =
    name:
    stdenv.mkDerivation {
      pname = "linux-guest-${name}";
      version = "0.0.0";
      dontUnpack = true;
      buildPhase = ''
        $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
          -Wl,--fatal-warnings -o ${name} ${../guest-tests + "/${name}.c"}
      '';
      installPhase = ''
        mkdir -p $out/bin
        cp ${name} $out/bin/
      '';
    };

  # A disposable key signs a copy of the candidate index, just as at
  # publication. Keep the public key and index in one output so they always
  # match, even when fetched from a cache. Only apk/ is served over HTTP.
  siteRepository =
    pkgs.runCommand "site-test-repository"
      {
        nativeBuildInputs = [
          apk-tools-host
          pkgs.openssl
        ];
      }
      ''
        directory="$out/apk/${repository.arch}"
        mkdir -p "$directory"
        ln -s ${repository}/${repository.arch}/*.apk "$directory/"
        cp ${repository}/${repository.arch}/Packages.adb "$directory/"
        chmod u+w "$directory/Packages.adb"

        openssl genrsa -out test.key 2048
        openssl pkey -in test.key -pubout -out "$out/site-test.rsa.pub"
        apk --allow-untrusted adbsign --sign-key test.key "$directory/Packages.adb"
        rm test.key
      '';

  assets = {
    # The guest image, kernel boot pieces and guest-side programs.
    "rootfs.erofs" = lowland.testImages.rootfs;
    "rootfs.ext4" = lowland.testImages.ext4Root;
    "boot.cpio" = vm-test.bootInitramfs;
    "lifecycle.erofs" = vm-test.installedDisk {
      name = "linux-guest-lifecycle";
      init = ../guest-tests/lifecycle-init.sh;
      contents = [ busybox ];
    };
    "network-test" = "${test-program "network-test"}/bin/network-test";
    "user-trap" = "${test-program "user-trap"}/bin/user-trap";
    "getdents-inode" = "${test-program "getdents-inode"}/bin/getdents-inode";

    # The runner's own disks.
    "runner-rootfs.erofs" = runner.rootfs;
    "runner-console.erofs" = vm-test.installedDisk {
      name = "linux-runner-console";
      init = ../runner/console-init.sh;
      contents = [ busybox ];
    };
    "runner-lifecycle.ext4" = vm-test.installedDisk {
      name = "linux-runner-lifecycle";
      format = "ext4";
      init = ../guest-tests/lifecycle-init.sh;
      contents = [ busybox ];
    };

    # Browser scenarios.
    "scheduler-handoff.erofs" = basic-init.schedulerHandoffDisk;
    "remote-vm.erofs" = basic-init.remoteMemoryDisk;
    "posix-spawn-stress.erofs" = basic-init.posixSpawnStressDisk;
    # Astro names the bundled worker by content hash.
    "opfs-disk-worker.js" = pkgs.runCommand "opfs-disk-worker.js" { } ''
      cp ${site.package}/_astro/opfs-disk-worker-*.js $out
    '';

    # The deployed site, and the candidate repository it installs from.
    site = site.package;
    apk = "${siteRepository}/apk";
    "site-test.rsa.pub" = "${siteRepository}/site-test.rsa.pub";
  };

  # Prebuilt roots the suites boot. The tests own every assertion; these
  # images only install what they run.
  suiteAssets = lowland.imageFixtures // {
    "go-programs.erofs" = mkImage {
      name = "go-programs-test";
      packages = [
        busybox
        age
        caddy
        fzf
        restic
        shfmt
        yq
      ];
    };
    "sdk-programs.erofs" = mkImage {
      name = "sdk-programs-test";
      packages = [
        busybox
        sdk.checks.build
        sdk.checks.cargo-ports
        sdk.checks.zig-build
      ];
    };
    "basic-init-boot.erofs" = basic-init.bootDisk;
  };

  allAssets = assets // suiteAssets;
  select = names: pkgs.linkFarm "lowland-test-assets" (lib.getAttrs names allAssets);
  manifest = builtins.fromJSON (builtins.readFile ../../scripts/test-suites.json);
  suites = builtins.mapAttrs (_name: suite: select suite.assets) manifest;
in
select (builtins.attrNames assets)
// {
  inherit select suites;
  assets = allAssets;
}
