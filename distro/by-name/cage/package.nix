{
  pkgs,
  stdenv,
  wlroots,
}:

# Shows one program full screen, with touch as well as pointer and keyboard.
stdenv.mkDerivation {
  pname = "cage";
  inherit (pkgs.cage) version src;

  patches = [ ./no-fork.patch ];

  depsBuildBuild = [ pkgs.pkg-config ];
  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.wayland-scanner
  ];
  buildInputs = [ wlroots ];

  mesonFlags = [
    "-Dman-pages=disabled"
    "-Dwerror=false"
  ];

  # wasm-ld resolves archive cycles itself and does not accept the options.
  postConfigure = ''
    sed -i 's/ -Wl,--start-group / /; s/ -Wl,--end-group//' build.ninja
  '';

  meta.hydraPlatforms = [ ];
}
