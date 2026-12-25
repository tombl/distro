{ pkgs, stdenv }:

stdenv.mkDerivation {
  pname = "libdisplay-info";
  inherit (pkgs.libdisplay-info) version src;

  depsBuildBuild = [ pkgs.pkg-config ];
  nativeBuildInputs = [
    pkgs.hwdata
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.python3
  ];

  mesonFlags = [ "-Ddefault_library=static" ];

  postPatch = "patchShebangs .";

  # wasm-ld resolves archive cycles itself and does not accept the options.
  postConfigure = ''
    sed -i 's/ -Wl,--start-group / /; s/ -Wl,--end-group//' build.ninja
  '';

  meta.hydraPlatforms = [ ];
}
