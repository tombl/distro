# A guest with the tools that bench.cjs and the *-programs.ts scripts use.
#   nix build --impure -f apps/devices/tests/rootfs.nix -o /tmp/devices-rootfs
let
  flake = builtins.getFlake "git+file://${toString ../../..}";
  pkgs = import flake.inputs.nixpkgs { };
  s = flake.legacyPackages.${builtins.currentSystem};
  usb-test = s.stdenv.mkDerivation {
    pname = "usb-test";
    version = "0";
    dontUnpack = true;
    buildInputs = [ s.libusb ];
    buildPhase = "$CC -Wall -Wextra -O2 -I${s.libusb}/include/libusb-1.0 -o usb-test ${../../../packages/lowland/test/fixtures/usb-test.c} -lusb-1.0";
    installPhase = "mkdir -p $out/bin; cp usb-test $out/bin/";
  };
  att-bench = s.stdenv.mkDerivation {
    pname = "att-bench";
    version = "0";
    dontUnpack = true;
    buildPhase = "$CC -O2 -o att-bench ${./att-bench.c}";
    installPhase = "mkdir -p $out/bin; cp att-bench $out/bin/";
  };
  pyserial =
    pkgs.runCommand "pyserial" { }
      "mkdir -p $out; cp -r ${pkgs.python3Packages.pyserial.src}/serial $out/ 2>/dev/null || { tar xf ${pkgs.python3Packages.pyserial.src}; cp -r */serial $out/; }";
in
s.mkImage {
  name = "devices-rootfs";
  packages = with s; [
    busybox
    usbutils
    dfu-util
    python3
    socat
    bluez-tools
    att-bench
    usb-test
  ];
  files."/usr/lib/python3.13/site-packages" = pyserial;
}
