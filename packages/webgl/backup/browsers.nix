let pkgs = (builtins.getFlake "git+file:///home/user/src/wayland").inputs.nixpkgs.legacyPackages.x86_64-linux;
in pkgs.playwright-driver.selectBrowsers { withChromium = false; withChromiumHeadlessShell = false; withFirefox = true; withWebkit = true; withFfmpeg = false; }
