{
  bytes,
  lib,
  kernel,
  linux-guest,
  lowland,
  lowland-image,
  pkgs,
  playwright,
  test-assets,
}:

let
  check =
    {
      project,
      browser ? project,
      built ? { },
      assets ? [ ],
    }:
    playwright.mkCheck {
      name = "browser-tests-${project}";
      package = "@lowland/browser-tests";
      directory = "packages/browser-tests";
      paths = [ "distro/build-support/vm-test/protocol.js" ];
      assets = test-assets.select assets;
      inherit project browser built;
    };

  engine =
    project:
    check {
      inherit project;
      built = {
        inherit
          bytes
          kernel
          linux-guest
          lowland
          ;
        # lowland.spec.js imports the facade; it boots /rootfs.erofs itself.
        inherit lowland-image;
      };
      assets = [
        "boot.cpio"
        "opfs-disk-worker.js"
        "posix-spawn-stress.erofs"
        "remote-vm.erofs"
        "rootfs.erofs"
        "scheduler-handoff.erofs"
      ];
    };
in
# The suite runs from the source tree, so the package itself is only the
# owner of its checks, one per project in playwright.config.js.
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
        assets = [
          "apk"
          "site"
        ];
      };
      site-live-firefox = check {
        project = "site-live-firefox";
        browser = "firefox";
        assets = [
          "apk"
          "site"
        ];
      };
    }
  );
}
