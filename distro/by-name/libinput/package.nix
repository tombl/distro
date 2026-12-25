{
  pkgs,
  stdenv,
  libevdev,
  libudev-zero,
}:

stdenv.mkDerivation {
  pname = "libinput";
  inherit (pkgs.libinput) version src;

  nativeBuildInputs = [
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.python3
  ];
  propagatedBuildInputs = [
    libevdev
    libudev-zero
  ];

  postPatch = ''
    patchShebangs .
    substituteInPlace meson.build --replace-fail \
      "shared_library('input'" "library('input'"
  '';

  postConfigure = ''
    sed -i 's/ -Wl,--start-group / /; s/ -Wl,--end-group//' build.ninja
  '';

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dlibwacom=false"
    "-Dmtdev=false"
    "-Ddebug-gui=false"
    "-Dtests=false"
    "-Dlua-plugins=disabled"
  ];

  meta.hydraPlatforms = [ ];
}
