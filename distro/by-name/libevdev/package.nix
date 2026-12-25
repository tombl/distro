{ pkgs, stdenv }:

stdenv.mkDerivation {
  pname = "libevdev";
  inherit (pkgs.libevdev) version src;

  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.python3
  ];

  postPatch = "patchShebangs .";

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dtests=disabled"
    "-Dtools=disabled"
    "-Ddocumentation=disabled"
  ];

  # Dependents need headers from a subdirectory, which `prefix=/` cannot find.
  postInstall = ''
    sed -i 's|^prefix=/$|prefix=''${pcfiledir}/../..|' $out/lib/pkgconfig/*.pc
  '';

  meta.hydraPlatforms = [ ];
}
