# The site's opinionated immutable system image. The guest package supplies the
# hidden agent disk; this image contains only the system userspace.
{
  apk-tools,
  busybox,
  e2fsprogs,
  mkImage,
  pkgs,
}:

mkImage {
  name = "site-rootfs";
  packages = [
    busybox
    apk-tools
    e2fsprogs
  ];
  files = {
    "/init" = {
      source = ./init.sh;
      mode = "0755";
    };
    "/sbin/site-init" = {
      source = ./init.sh;
      mode = "0755";
    };
    "/sbin/install-lowland" = {
      source = ./install-system.sh;
      mode = "0755";
    };
    "/etc/apk/keys/site.rsa.pub" = ./keys/site.rsa.pub;
    "/etc/os-release" = pkgs.writeText "site-os-release" ''
      NAME="Lowland"
      ID=lowland
      PRETTY_NAME="Lowland"
      HOME_URL="https://low.land/"
      BUG_REPORT_URL="https://github.com/tombl/distro/issues"
    '';
    "/etc/apk/repositories" = pkgs.writeText "site-apk-repositories" ''
      http://assets.low.land/apk/wasm32/Packages.adb
    '';
    "/etc/resolv.conf" = pkgs.writeText "site-resolv.conf" ''
      nameserver 192.0.2.1
    '';
  };
}
