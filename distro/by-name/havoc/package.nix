{
  pkgs,
  stdenv,
  libxkbcommon,
  wayland,
}:

# A terminal that needs nothing beyond Wayland: its font is built in.
stdenv.mkDerivation {
  pname = "havoc";
  inherit (pkgs.havoc) version src;

  patches = [ ./no-mmap-no-fork.patch ];

  depsBuildBuild = [ pkgs.pkg-config ];
  nativeBuildInputs = [
    pkgs.pkg-config
    pkgs.wayland-scanner
  ];
  buildInputs = [
    libxkbcommon
    wayland
  ];

  makeFlags = [
    "PREFIX="
    "WAYLAND_PROTOCOLS_DIR=${pkgs.wayland-protocols}/share/wayland-protocols"
    "CFLAGS=-O2"
  ];

  meta.hydraPlatforms = [ ];
}
