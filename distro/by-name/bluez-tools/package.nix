# The BlueZ programs that talk to the kernel directly. BlueZ's configure
# demands GLib and D-Bus, which none of these use, so build them without it.
{
  pkgs,
  stdenv,
  src ? pkgs.bluez.src,
}:

stdenv.mkDerivation {
  pname = "bluez-tools";
  inherit (pkgs.bluez) version;
  inherit src;

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild
    touch config.h
    flags="-O2 -I. -Ilib -DVERSION=\"$version\" -DSTORAGEDIR=\"/var/lib/bluetooth\""
    lib="lib/bluetooth/bluetooth.c lib/bluetooth/hci.c lib/bluetooth/uuid.c src/shared/util.c"
    shared=src/shared
    $CC $flags -o hciconfig tools/hciconfig.c $lib
    $CC $flags -o hcitool tools/hcitool.c src/oui.c $lib
    $CC $flags -o btgatt-client tools/btgatt-client.c $lib \
      $shared/{att,crypto,queue,gatt-db,gatt-client,gatt-helpers}.c \
      $shared/{io-mainloop,timeout-mainloop,mainloop,mainloop-notify}.c
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    install -Dt $out/bin hciconfig hcitool btgatt-client
    runHook postInstall
  '';
}
