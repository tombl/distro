# WebKit from an older nixpkgs: rev -> the browsers directory of its Playwright
{ rev }:
let pkgs = import (builtins.fetchTarball "https://github.com/NixOS/nixpkgs/archive/${rev}.tar.gz") { system = "x86_64-linux"; config = { }; overlays = [ ]; };
in pkgs.playwright-driver.selectBrowsers {
  withChromium = false; withChromiumHeadlessShell = false; withFirefox = false; withWebkit = true; withFfmpeg = false;
}
