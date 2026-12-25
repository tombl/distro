{
  basic-init,
  busybox,
  mkImage,
  vm-test,
}:

let
  package = mkImage {
    name = "runner-rootfs";
    packages = [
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
  };
in
package
// {
  tests.mount = vm-test.installedTest {
    name = "runner-rootfs";
    init = ./rootfs-smoke-test.sh;
    contents = [
      basic-init
      busybox
    ];
    files = {
      "/bin/basic-init" = "${basic-init}/bin/init";
    };
  };
}
