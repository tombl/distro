{
  pkgs,
  stdenv,
  wayland,
}:

# Weston's smallest software-rendered client, without the rest of Weston.
stdenv.mkDerivation {
  pname = "weston-simple-shm";
  inherit (pkgs.weston) version src;

  patches = [ ./no-mmap.patch ];

  nativeBuildInputs = [ pkgs.wayland-scanner ];
  buildInputs = [ wayland ];

  dontConfigure = true;
  buildPhase = ''
    runHook preBuild

    xdg=${pkgs.wayland-protocols}/share/wayland-protocols/stable/xdg-shell/xdg-shell.xml
    wayland-scanner client-header $xdg xdg-shell-client-protocol.h
    wayland-scanner private-code $xdg xdg-shell-protocol.c
    touch config.h
    $CC -O2 -D_GNU_SOURCE -DHAVE_MEMFD_CREATE -DHAVE_POSIX_FALLOCATE -DHAVE_STRCHRNUL \
      -I. -Iinclude -o weston-simple-shm clients/simple-shm.c shared/os-compatibility.c \
      xdg-shell-protocol.c -lwayland-client -lm

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    install -Dm755 weston-simple-shm $out/bin/weston-simple-shm
    runHook postInstall
  '';

  meta.hydraPlatforms = [ ];
}
