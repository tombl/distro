{
  bash,
  basic-init,
  busybox,
  lib,
  lowland,
  pkgs,
  runner,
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
          -Wl,--fatal-warnings -o ${name} ${../../../packages/lowland/test/guest/fixtures + "/${name}.c"}
      '';
      installPhase = ''
        mkdir -p $out/bin
        cp ${name} $out/bin/
      '';
    };

  assets = {
    # The guest image, kernel boot pieces and guest-side programs.
    "rootfs.erofs" = lowland.testImages.rootfs;
    "rootfs.ext4" = lowland.testImages.ext4Root;
    "boot.cpio" = vm-test.bootInitramfs;
    "lifecycle.erofs" = vm-test.installedDisk {
      name = "linux-guest-lifecycle";
      init = ../../../packages/lowland/test/guest/fixtures/lifecycle-init.sh;
      contents = [ busybox ];
    };
    "clone-released-memory" = "${test-program "clone-released-memory"}/bin/clone-released-memory";
    bash = "${bash}/bin/bash";
    "cpu-time" = "${test-program "cpu-time"}/bin/cpu-time";
    "exec-creds" = "${test-program "exec-creds"}/bin/exec-creds";
    "exec-rewrite" = "${test-program "exec-rewrite"}/bin/exec-rewrite";
    "network-test" = "${test-program "network-test"}/bin/network-test";
    "user-trap" = "${test-program "user-trap"}/bin/user-trap";
    "memory-zero" = "${test-program "memory-zero"}/bin/memory-zero";
    "getdents-inode" = "${test-program "getdents-inode"}/bin/getdents-inode";
    "secureexec" = "${test-program "secureexec"}/bin/secureexec";
    "spawn-exit" = "${test-program "spawn-exit"}/bin/spawn-exit";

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
      init = ../../../packages/lowland/test/guest/fixtures/lifecycle-init.sh;
      contents = [ busybox ];
    };

    # Browser scenarios.
    "scheduler-handoff.erofs" = basic-init.schedulerHandoffDisk;
    "remote-vm.erofs" = basic-init.remoteMemoryDisk;
    "posix-spawn-stress.erofs" = basic-init.posixSpawnStressDisk;
    "grow-while-threads-end.erofs" = basic-init.growWhileThreadsEndDisk;
    "thread-trap.erofs" = basic-init.threadTrapDisk;
  };

  select = names: pkgs.linkFarm "lowland-test-assets" (lib.getAttrs names assets);
in
select (builtins.attrNames assets) // { inherit select; }
