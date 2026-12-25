{ pkgs, stdenv }:

# The libraries only. The scanner runs on the build machine, libwayland-egl
# needs EGL, and libwayland-cursor and the server's wl_shm need mmap(), which
# compositors built on wlroots replace anyway.
stdenv.mkDerivation {
  pname = "wayland";
  inherit (pkgs.wayland) version src;

  patches = [ ./no-mmap-no-ffi.patch ];

  depsBuildBuild = [ pkgs.pkg-config ];
  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.wayland-scanner
  ];

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dscanner=false"
    "-Dtests=false"
    "-Ddocumentation=false"
    "-Ddtd_validation=false"
  ];

  meta.hydraPlatforms = [ ];
}
