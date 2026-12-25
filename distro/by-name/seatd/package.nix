{ pkgs, stdenv }:

# libseat: only its "noop" backend in use, which opens devices
# directly: set LIBSEAT_BACKEND=noop. It does not build without another one.
stdenv.mkDerivation {
  pname = "seatd";
  inherit (pkgs.seatd) version src;

  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
  ];

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dlibseat-logind=disabled"
    "-Dlibseat-seatd=enabled"
    "-Dwerror=false"
    "-Dlibseat-builtin=disabled"
    "-Dserver=disabled"
    "-Dexamples=disabled"
    "-Dman-pages=disabled"
  ];

  meta.hydraPlatforms = [ ];
}
