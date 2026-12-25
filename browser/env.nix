# REPO=... nix build --impure -f env.nix : browsers, driver and fonts matching the repository's pins
let
  flake = builtins.getFlake "git+file://${builtins.getEnv "REPO"}";
  system = builtins.currentSystem;
  pkgs = import flake.inputs.nixpkgs { inherit system; };
  font = pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; };
  scope = flake.legacyPackages.${system};
in
pkgs.writeText "browser-env" ''
  export __EGL_VENDOR_LIBRARY_FILENAMES=${pkgs.mesa}/share/glvnd/egl_vendor.d/50_mesa.json
  export FONTCONFIG_FILE=${font} LIBGL_ALWAYS_SOFTWARE=1 LIBGL_DRIVERS_PATH=${pkgs.mesa}/lib/dri
  export PLAYWRIGHT_BROWSERS_PATH=${
    pkgs.playwright-driver.selectBrowsers {
      withChromium = true;
      withChromiumHeadlessShell = true;
      withFirefox = true;
      withWebkit = true;
      withFfmpeg = false;
      fontconfig_file = font;
    }
  }
  export PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu-24.04 PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=true WEBKIT_DISABLE_DMABUF_RENDERER=1
  export PLAYWRIGHT_DRIVER=${pkgs.playwright-driver} NODE=${pkgs.nodejs_26}/bin/node
  export LOWLAND=${scope.jsPackages.lowland.machine or scope.lowland.machine} INITRAMFS=${scope.vm-test.bootInitramfs}
  export RUNNER=${scope.vm-test.runner}
''
