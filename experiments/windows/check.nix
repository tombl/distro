{
  distro ? builtins.getFlake (toString ../..),
  system ? builtins.currentSystem,
}:
let
  p = distro.legacyPackages.${system};
  pkgs = distro.inputs.nixpkgs.legacyPackages.${system};
  fontconfig = pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; };
  run =
    browser:
    p.node-workspace.mkTest {
      name = "window-experiment-${browser}";
      paths = [
        "experiments/windows"
        "apps/site/src/display"
        "apps/site/src/windows"
      ];
      built = { };
      assets = import ./default.nix { inherit distro system; };
      env = {
        PLAYWRIGHT_BROWSERS_PATH = pkgs.playwright-driver.selectBrowsers {
          withChromium = browser == "chromium";
          withChromiumHeadlessShell = browser == "chromium";
          withFirefox = browser == "firefox";
          withWebkit = browser == "webkit";
          withFfmpeg = false;
          fontconfig_file = fontconfig;
        };
        PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = "ubuntu-24.04";
        PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
        FONTCONFIG_FILE = fontconfig;
        LIBGL_ALWAYS_SOFTWARE = "1";
        LIBGL_DRIVERS_PATH = "${pkgs.mesa}/lib/dri";
        WEBKIT_DISABLE_DMABUF_RENDERER = "1";
      };
      command = ''
        export HOME="$TMPDIR/home" XDG_CACHE_HOME="$TMPDIR/cache" XDG_CONFIG_HOME="$TMPDIR/config"
        mkdir -p "$HOME" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME"
        node --test apps/site/src/display/{host,origins}.test.mjs apps/site/src/windows/*/*.test.mjs
        # Share the bridge suite's Playwright dependency, with no new workspace package.
        cd experiments/windows
        ln -s ../../apps/bridge-site/node_modules node_modules
        node_modules/.bin/playwright test --project=${browser} --reporter=line
      '';
    };
in
pkgs.lib.genAttrs [ "chromium" "firefox" "webkit" ] run
