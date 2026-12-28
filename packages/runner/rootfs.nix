{
  apk-tools,
  basic-init,
  busybox,
  mkImage,
}:

mkImage {
  name = "runner-rootfs";
  packages = [
    apk-tools
    basic-init
    busybox
  ];
  files."/init" = {
    source = ./rootfs-init.sh;
    mode = "0755";
  };
  # A real copy, not a link: the wasm kernel cannot exec (or even stat -x)
  # through a symlink to an executable.
  files."/bin/basic-init" = "${basic-init}/bin/init";
}
