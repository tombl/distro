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
      ]
      ++ lib.optional (lib.hasPrefix "site-live" project) "apps/bridge-site/public";
      assets = test-assets.select assets;
      inherit project browser;
      # Typecheck the page and specs in every project. Only the engine
      # scenarios boot the runtime from the workspace.
      built = {
        lowland = lowland.dist;
        assets = runtimeAssets;
      };
    };

  siteLiveAssets = [
    "apk"
    "site"
    "site-test.rsa.pub"
  ];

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
        "opfs-disk-worker.js"
        "posix-spawn-stress.erofs"
        "remote-vm-busy.erofs"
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
    // {
      # The site's service worker is built with the site, not kept as a source file.
      service-worker = check {
        project = "service-worker";
        browser = "chromium";
        assets = [ "site" ];
      };
      site-live = check {
        project = "site-live";
        browser = "chromium";
        assets = siteLiveAssets;
      };
      site-live-firefox = check {
        project = "site-live-firefox";
        browser = "firefox";
        assets = siteLiveAssets;
      };
    }
  );
}
