{
  bluez-tools,
  busybox,
  dfu-util,
  libusb,
  mkImage,
  pkgs,
  stdenv,
  label ? "LOWLAND_ROOT",
  format ? "erofs",
  size ? "256M",
}:

let
  usb-test = stdenv.mkDerivation {
    pname = "usb-test";
    version = "0";
    dontUnpack = true;
    buildInputs = [ libusb ];
    buildPhase = ''
      $CC -Wall -O2 -I${libusb}/include/libusb-1.0 -o usb-test ${./test/fixtures/usb-test.c} -lusb-1.0
    '';
    installPhase = "install -D usb-test $out/bin/usb-test";
  };
in
mkImage {
  name = "guest-rootfs";
  inherit format label size;
  packages = [
    bluez-tools
    busybox
    dfu-util
    usb-test
  ];
  files."/etc/resolv.conf" = pkgs.writeText "resolv.conf" ''
    nameserver 192.0.2.1
  '';
}
