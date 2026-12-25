# A page that lends the visitor's serial ports, USB and Bluetooth devices to a guest.
# `nix run .#devices` serves it on http://localhost:8000.
{
  bluez-tools,
  busybox,
  dfu-util,
  lowland,
  mkImage,
  pkgs,
  socat,
  usbutils,
}:

let
  rootfs = mkImage {
    name = "devices-rootfs";
    packages = [
      bluez-tools
      busybox
      dfu-util
      socat
      usbutils
    ];
    files."/etc/passwd" = pkgs.writeText "passwd" "root:x:0:0:root:/root:/bin/sh\n";
  };
in
pkgs.runCommand "devices"
  {
    nativeBuildInputs = [ pkgs.esbuild ];
    passthru = { inherit rootfs; };
    meta.mainProgram = "devices";
  }
  ''
    www=$out/share/devices
    mkdir -p $www/lowland $out/bin
    cp ${./index.html} $www/index.html
    cp ${./main.js} $www/main.js
    cp -r ${../site/vendor} $www/vendor
    cp ${rootfs} $www/rootfs.erofs
    cp -rL ${lowland}/dist ${lowland}/vmlinux.wasm ${lowland}/agent.img $www/lowland/
    esbuild ${../../packages/lowland/test}/fakes.ts --bundle --format=esm --outfile=$www/fakes.js

    cat > $out/bin/devices <<EOF
    #!${pkgs.runtimeShell}
    exec ${pkgs.nodejs_26}/bin/node ${./serve.js} $www "\$@"
    EOF
    chmod +x $out/bin/devices
  ''
