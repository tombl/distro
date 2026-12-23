{
  busybox,
  lib,
  pkgs,
  runner,
  vm-test,
}:

# The fixed layout behind $LOWLAND_TEST_ASSETS (scripts/test-assets.ts). The
# whole set is `nix build .#test-assets`, which is what tests build for
# themselves outside Nix. Each check instead gets `select [ ... ]`, a link farm
# of only the names it reads, so it reruns only when those assets change.

let
  assets = {
    # The kernel boot pieces.
    "boot.cpio" = vm-test.bootInitramfs;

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

  };

  select = names: pkgs.linkFarm "lowland-test-assets" (lib.getAttrs names assets);
in
select (builtins.attrNames assets) // { inherit select; }
