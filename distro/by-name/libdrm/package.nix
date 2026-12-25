{ pkgs, stdenv }:

stdenv.mkDerivation {
  pname = "libdrm";
  inherit (pkgs.libdrm) version src;

  # Only the legacy drmMap() family uses mmap().
  patches = [ ./no-mmap.patch ];

  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.python3
  ];

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dauto_features=disabled"
    "-Dtests=false"
  ];

  # Dependents need headers from a subdirectory, which `prefix=/` cannot find.
  postInstall = ''
    sed -i 's|^prefix=/$|prefix=''${pcfiledir}/../..|' $out/lib/pkgconfig/*.pc
  '';

  meta.hydraPlatforms = [ ];
}
