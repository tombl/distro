{
  pkgs,
  stdenv,
  src ? pkgs.usbutils.src,
  libusb,
  libudev-zero,
}:

stdenv.mkDerivation {
  pname = "usbutils";
  inherit (pkgs.usbutils) version;
  inherit src;

  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
  ];
  buildInputs = [
    libusb
    libudev-zero
  ];

  # Meson writes GNU ld's archive groups. wasm-ld does not accept them, and
  # resolves cycles between archives by itself.
  postConfigure = ''
    substituteInPlace build.ninja \
      --replace-quiet ' -Wl,--start-group ' ' ' \
      --replace-quiet ' -Wl,--end-group' ' '
  '';
}
