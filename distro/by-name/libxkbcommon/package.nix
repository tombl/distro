{ pkgs, stdenv }:

stdenv.mkDerivation {
  pname = "libxkbcommon";
  inherit (pkgs.libxkbcommon) version src;

  nativeBuildInputs = [
    pkgs.bison
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
  ];

  # The tests always build, and fork().
  postPatch = ''
    sed -i '/^# Tests$/,/^# Documentation\.$/d' meson.build
    substituteInPlace meson.build \
      --replace-fail "    'merge-modes': has_merge_modes_tests," ""
  '';

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dxkb-config-root=/share/X11/xkb"
    "-Dx-locale-root=/share/X11/locale"
    "-Denable-tools=false"
    "-Denable-x11=false"
    "-Denable-docs=false"
    "-Denable-wayland=false"
    "-Denable-xkbregistry=false"
    "-Denable-bash-completion=false"
  ];

  meta.hydraPlatforms = [ ];
}
