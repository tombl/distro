{
  lib,
  lowland,
  pkgs,
  playwright,
  test-assets,
}:

let
  check =
    {
      project,
      browser ? project,
      runtimeAssets ? [ ],
      assets ? [ ],
    }:
    playwright.mkCheck {
      name = "browser-tests-${project}";
      package = "@lowland/browser-tests";
      directory = "packages/browser-tests";
      paths = [
        "distro/build-support/vm-test/protocol.ts"
      ];
      assets = test-assets.select assets;
      inherit project browser;
      # Typecheck the page and specs in every project. Only the engine
      # scenarios boot the runtime from the workspace.
      built = {
        lowland = lowland.dist;
        assets = runtimeAssets;
      };
    };

  engine =
    project:
    check {
      inherit project;
      # The specs boot /rootfs.erofs from the test assets themselves.
      runtimeAssets = [
        lowland.assets.kernel
        lowland.assets.agent
      ];
      assets = [
        "boot.cpio"
        "grow-while-threads-end.erofs"
        "posix-spawn-stress.erofs"
        "remote-vm.erofs"
        "rootfs.erofs"
        "scheduler-handoff.erofs"
        "thread-trap.erofs"
      ];
    };
in
# The suite runs from the source tree, so the package itself is only the
# owner of its checks, one per project in playwright.config.ts.
pkgs.runCommand "browser-tests" { } "mkdir $out"
// {
  tests = lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux (
    lib.genAttrs [ "chromium" "firefox" "webkit" ] engine
  );
}
