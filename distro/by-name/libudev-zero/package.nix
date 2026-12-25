{
  pkgs,
  stdenv,
  src ? pkgs.libudev-zero.src,
}:

# libudev's interface over sysfs, without the udev daemon.
stdenv.mkDerivation {
  pname = "libudev-zero";
  inherit (pkgs.libudev-zero) version;
  inherit src;

  makeFlags = [ "PREFIX=" ];
  buildFlags = [ "libudev.a" ];
  installTargets = [ "install-static" ];

  # Only other builds read this file, and they need the staged location.
  postInstall = ''
    sed -i "s,^prefix=.*,prefix=$out," $out/lib/pkgconfig/libudev.pc
  '';

  meta.hydraPlatforms = [ ];
}
