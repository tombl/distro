{
  basic-init,
  busybox,
  lib,
  lowland,
  pkgs,
  runner,
  site,
  stdenv,
  vm-test,
}:

# The fixed layout behind $LOWLAND_TEST_ASSETS (scripts/test-assets.ts). The
# whole set is `nix build .#test-assets`, which is what tests build for
# themselves outside Nix. Each check instead gets `select [ ... ]`, a link farm
# of only the names it reads, so it reruns only when those assets change.

let
  test-program =
    name:
    stdenv.mkDerivation {
      pname = "linux-guest-${name}";
      version = "0.0.0";
      dontUnpack = true;
      buildPhase = ''
        $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
          -Wl,--fatal-warnings -o ${name} ${../../../packages/lowland/test/fixtures + "/${name}.c"}
      '';
      installPhase = ''
        mkdir -p $out/bin
        cp ${name} $out/bin/
      '';
    };

  assets = {
    # The guest image, kernel boot pieces and guest-side programs.
    "agent.img" = lowland.agentDisk;
    "rootfs.erofs" = lowland.rootfs;
    "rootfs.ext4" = lowland.ext4Root;
    "wrong-root.erofs" = lowland.wrongRoot;
    "boot.cpio" = vm-test.bootInitramfs;
    "lifecycle.erofs" = vm-test.installedDisk {
      name = "linux-guest-lifecycle";
      init = ../../../packages/lowland/test/fixtures/lifecycle-init.sh;
      contents = [ busybox ];
    };
    "network-test" = "${test-program "network-test"}/bin/network-test";
    "user-trap" = "${test-program "user-trap"}/bin/user-trap";
    "getdents-inode" = "${test-program "getdents-inode"}/bin/getdents-inode";

    # What mkfs.erofs writes without compression, for the JavaScript reader.
    "plain.erofs" = pkgs.runCommand "plain.erofs" { nativeBuildInputs = [ pkgs.erofs-utils ]; } ''
      mkdir -p tree/directory
      seq 1 2000 >tree/large
      echo small >tree/small
      touch tree/empty
      chmod 700 tree/directory
      chmod 755 tree/small
      ln tree/small "tree/small again"
      ln -s ../small tree/directory/link
      mkfs.erofs -T0 -x-1 --all-root $out tree
    '';

    # The runner's own disks.
    "runner-rootfs.erofs" = runner.rootfs;
    "runner-console.erofs" = vm-test.installedDisk {
      name = "linux-runner-console";
      init = ../../../packages/runner/console-init.sh;
      contents = [ busybox ];
    };
    "runner-lifecycle.ext4" = vm-test.installedDisk {
      name = "linux-runner-lifecycle";
      format = "ext4";
      init = ../../../packages/lowland/test/fixtures/lifecycle-init.sh;
      contents = [ busybox ];
    };

    # Browser scenarios.
    "scheduler-handoff.erofs" = basic-init.schedulerHandoffDisk;
    "remote-vm.erofs" = basic-init.remoteMemoryDisk;
    "posix-spawn-stress.erofs" = basic-init.posixSpawnStressDisk;
    "grow-while-threads-end.erofs" = basic-init.growWhileThreadsEndDisk;
    "opfs-disk-worker.js" = "${site.opfsDiskWorker}/opfs-disk-worker.js";

    # The deployed site, and the candidate repository it installs from.
    inherit site;
    apk = site.repository;
  };

  select = names: pkgs.linkFarm "lowland-test-assets" (lib.getAttrs names assets);
in
select (builtins.attrNames assets) // { inherit select; }
