{
  pkgs,
  stdenv,
  wayland,
  pixman,
  libxkbcommon,
  libinput,
  libdrm,
  libdisplay-info,
  seatd,
}:

# A software-rendered wlroots. Buffers are memfds: the pixman renderer reads
# and writes them with pread() and pwrite(), and udmabuf hands them to KMS.
stdenv.mkDerivation {
  pname = "wlroots";
  inherit (pkgs.wlroots_0_20) version src;

  patches = [ ./no-mmap.patch ];

  depsBuildBuild = [ pkgs.pkg-config ];
  nativeBuildInputs = [
    pkgs.hwdata
    pkgs.meson
    pkgs.ninja
    pkgs.pkg-config
    pkgs.wayland-scanner
  ];
  propagatedBuildInputs = [
    libdisplay-info
    libdrm
    libinput
    libxkbcommon
    pixman
    seatd
    wayland
    pkgs.wayland-protocols
  ];

  mesonFlags = [
    "-Ddefault_library=static"
    "-Dwerror=false"
    "-Dauto_features=disabled"
    "-Dbackends=drm,libinput"
    "-Drenderers="
    "-Dallocators=udmabuf"
    "-Dsession=enabled"
    "-Dexamples=true"
  ];

  # wasm-ld resolves archive cycles itself and does not accept the options.
  postConfigure = ''
    sed -i 's/ -Wl,--start-group / /; s/ -Wl,--end-group//' build.ninja
  '';

  postInstall = ''
    install -Dm755 tinywl/tinywl $out/bin/tinywl
    sed -i 's|^prefix=/$|prefix=''${pcfiledir}/../..|' $out/lib/pkgconfig/*.pc
  '';

  meta.hydraPlatforms = [ ];
}
