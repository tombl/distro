# The image that rootImage() from lowland/image attaches: the least that can
# install everything else from the public package repository. It isn't
# compressed.
{
  apk-tools,
  busybox,
  ca-certificates,
  mkImage,
  pkgs,
}:

mkImage {
  name = "lowland-rootfs";
  packages = [
    busybox
    apk-tools
    ca-certificates
  ];
  files = {
    "/etc/apk/keys/site.rsa.pub" = ../../apps/site/keys/site.rsa.pub;
    "/etc/apk/repositories" = pkgs.writeText "apk-repositories" ''
      http://assets.low.land/apk/wasm32/Packages.adb
    '';
    "/etc/resolv.conf" = pkgs.writeText "resolv.conf" ''
      nameserver 192.0.2.1
    '';
  };
}
