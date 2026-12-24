{
  apk-tools-host,
  bash,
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
    name: test-program-from name (../../../packages/lowland/test/guest/fixtures + "/${name}.c");
  test-program-from =
    name: source:
    stdenv.mkDerivation {
      pname = "linux-guest-${name}";
      version = "0.0.0";
      dontUnpack = true;
      buildPhase = ''
        $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
          -Wl,--fatal-warnings -o ${name} ${source}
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
        directory="$out/apk/${site.repository.arch}"
        mkdir -p "$directory"
        ln -s ${site.repository}/${site.repository.arch}/*.apk "$directory/"
        cp ${site.repository}/${site.repository.arch}/Packages.adb "$directory/"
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
    "virtio-bench" =
      "${test-program-from "virtio-bench" ../../../packages/lowland/bench/virtio/guest.c}/bin/virtio-bench";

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
    # The disk worker imports the same machine modules as the page.
    "opfs-disk-worker.js" = pkgs.runCommand "opfs-disk-worker.js" { } ''
      cp ${site}/assets/*/scripts/opfs-disk-worker.js $out
    '';

    # The deployed site, and the candidate repository it installs from.
    inherit site;
    apk = "${siteRepository}/apk";
    "site-test.rsa.pub" = "${siteRepository}/site-test.rsa.pub";
  };

  select = names: pkgs.linkFarm "lowland-test-assets" (lib.getAttrs names assets);
in
select (builtins.attrNames assets) // { inherit select; }
