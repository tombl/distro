{
  pkgs,
  stdenv,
  src ? pkgs.dfu-util.src,
  libusb,
}:

stdenv.mkDerivation {
  pname = "dfu-util";
  inherit (pkgs.dfu-util) version;
  inherit src;

  nativeBuildInputs = [ pkgs.pkg-config ];
  buildInputs = [ libusb ];
}
