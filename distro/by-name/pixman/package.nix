{ pkgs, stdenv }:

stdenv.mkDerivation {
  pname = "pixman";
  inherit (pkgs.pixman) version src;

  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
  ];

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dauto_features=disabled"
    "-Dtests=disabled"
    "-Ddemos=disabled"
  ];

  # Dependents need headers from a subdirectory, which `prefix=/` cannot find.
  postInstall = ''
    sed -i 's|^prefix=/$|prefix=''${pcfiledir}/../..|' $out/lib/pkgconfig/*.pc
  '';

  meta.hydraPlatforms = [ ];
}
