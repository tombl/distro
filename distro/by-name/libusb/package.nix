{
  pkgs,
  stdenv,
  src ? pkgs.libusb1.src,
}:

stdenv.mkDerivation {
  pname = "libusb";
  inherit (pkgs.libusb1) version;
  inherit src;

  patches = [ ./no-mmap.patch ];

  nativeBuildInputs = [ pkgs.autoreconfHook ];

  # No udev daemon runs in the guest: libusb scans sysfs and listens for the
  # kernel's own uevents instead.
  configureFlags = [
    "--disable-shared"
    "--enable-static"
    "--disable-udev"
  ];

  # Only other builds read this file, and they need the staged location.
  postInstall = ''
    sed -i "s,^prefix=.*,prefix=$out," $out/lib/pkgconfig/libusb-1.0.pc
  '';

  # A library that the scope's programs link, not a package for users.
  meta.hydraPlatforms = [ ];
}
