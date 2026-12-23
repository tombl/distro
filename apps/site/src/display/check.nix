{
  distro ? builtins.getFlake (toString ../../../..),
  system ? builtins.currentSystem,
}:
let
  p = distro.legacyPackages.${system};
  pkgs = distro.inputs.nixpkgs.legacyPackages.${system};
  image = p.mkImage {
    name = "windows-bare";
    packages = [
      p.busybox
      p.view
    ];
  };
in
pkgs.runCommand "site-display-check"
  {
    nativeBuildInputs = [ pkgs.nodejs_26 ];
    passthru = { inherit image; };
    DISPLAY_IMAGE = image;
    PYTHON_IMAGE = p.mkImage {
      name = "display-python";
      packages = [
        p.busybox
        p.ca-certificates
        p.ncurses
        p.openssl
        p.python3
        p.python-view
      ];
    };
  }
  ''
    mkdir node_modules
    ln -s ${p.jsPackages.lowland} node_modules/lowland
    cp ${./host.ts} host.ts
    cp ${./host.test.mjs} host.test.mjs
    cp ${./guest.test.mjs} guest.test.mjs
    node --test host.test.mjs guest.test.mjs
    touch "$out"
  ''
