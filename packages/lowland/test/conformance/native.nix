# The same suites on native Linux: the same musl and Linux releases, the same
# sources and scripts, with GCC for x86-64. It boots a KVM guest, because
# many of the tests need root, and some set the clock.
#
# result/bin/native LIST runs the tests in the file LIST, and prints what run.sh does.
{
  flake ? builtins.getFlake (toString ../../../..),
  pkgs ? flake.inputs.nixpkgs.legacyPackages.x86_64-linux,
  # Which to include, separated by spaces.
  only ? "libc-test posix ltp",
}:

let
  inherit (pkgs) lib;
  sources = lib.importJSON ./sources.json;

  libc-test = pkgs.fetchgit { inherit (sources.libc-test) url rev hash; };
  ltp = pkgs.pkgsStatic.stdenv.mkDerivation {
    name = "ltp-configured";
    src = pkgs.fetchurl {
      inherit (sources.ltp) url;
      hash = sources.ltp.integrity;
    };
    nativeBuildInputs = [ pkgs.pkg-config ];
    dontAddStaticConfigureFlags = true;
    configureFlags = [
      "--without-numa"
      "--without-tirpc"
      "--without-modules"
    ];
    buildPhase = "(cd lib && sh ./gen_version.sh)";
    installPhase = "cp -r . $out";
    dontFixup = true;
  };

  programs =
    suite: src:
    pkgs.pkgsStatic.stdenv.mkDerivation {
      name = "conformance-${suite}";
      dontUnpack = true;
      # The suites pass their own flags, and some tests overflow buffers on purpose.
      hardeningDisable = [ "all" ];
      buildPhase = "CORES=$NIX_BUILD_CORES sh ${./build.sh} ${suite} ${src} $out";
      dontInstall = true;
    };

  suites = lib.getAttrs (lib.splitString " " only) {
    inherit libc-test ltp;
    posix = ltp;
  };

  directories = "dev proc root sys tmp";
  root = pkgs.runCommand "conformance-root" { } ''
    mkdir $out
    cd $out
    mkdir ${directories} suites
    cp -r ${pkgs.pkgsStatic.busybox}/bin bin
    cp -r ${./etc} etc
    cp ${./run.sh} run.sh
    chmod -R u+w .
    mkdir suites/index
    ${lib.concatMapAttrsStringSep "\n" (suite: src: ''
      cp -r ${programs suite src}/. suites
      chmod -R u+w suites
      sh ${./index.sh} ${suite} suites >suites/index/${suite}
    '') suites}
  '';
  disk = pkgs.runCommand "conformance.erofs" { nativeBuildInputs = [ pkgs.erofs-utils ]; } ''
    mkfs.erofs --quiet --all-root $out ${root}
  '';

  inherit (pkgs.linuxPackages_latest) kernel;
  modules = [
    "virtio_pci"
    "virtio_blk"
    "erofs"
    "overlay"
    "ext2"
    "ext4"
    "loop"
  ];
  closure = pkgs.makeModulesClosure {
    rootModules = modules;
    kernel = kernel.modules;
    firmware = pkgs.emptyDirectory;
    allowMissing = true;
  };
  init = pkgs.writeScript "init" ''
    #!/bin/busybox sh
    /bin/busybox mkdir -p /proc /dev /rw /lower /system /sbin
    /bin/busybox --install -s /bin
    mount -t proc proc /proc
    mount -t devtmpfs dev /dev
    for module in ${toString modules}; do modprobe $module; done
    mount -t tmpfs tmpfs /rw
    mkdir /rw/upper /rw/work
    mount -t erofs -o ro /dev/vda /lower
    mount -t overlay -o lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work overlay /system
    mount --move /dev /system/dev
    mount --move /proc /system/proc
    exec switch_root /system /bin/sh -c '
      mount -t sysfs sys /sys
      mount -t tmpfs -o mode=1777 tmpfs /tmp
      mkdir -p /dev/pts /dev/shm
      mount -t devpts devpts /dev/pts
      mount -t tmpfs -o mode=1777 tmpfs /dev/shm
      ifconfig lo up
      hostname lowland
      tr -d "\0" </dev/vdc >/list
      sh /run.sh </list
      poweroff -f'
  '';
  initrd = pkgs.makeInitrd {
    contents = [
      {
        object = init;
        symlink = "/init";
      }
      {
        object = "${closure}/lib";
        symlink = "/lib";
      }
      {
        object = "${pkgs.pkgsStatic.busybox}/bin/busybox";
        symlink = "/bin/busybox";
      }
      {
        object = pkgs.runCommand "mount-point" { } "mkdir $out";
        symlink = "/unused";
      }
    ];
  };
in
pkgs.writeShellApplication {
  name = "native";
  runtimeInputs = [
    pkgs.qemu_kvm
    pkgs.coreutils
  ];
  derivationArgs.passthru = {
    inherit root initrd;
    programs = lib.mapAttrs programs suites;
  };
  text = ''
    scratch=$(mktemp -d)
    trap 'rm -r "$scratch"' EXIT
    truncate -s 320M "$scratch/disk"
    cp "$1" "$scratch/list"
    truncate -s %512 "$scratch/list"
    qemu-kvm -accel kvm -cpu host -smp 4 -m 3G -no-reboot -nodefaults -display none -serial stdio \
      -kernel ${kernel}/bzImage -initrd ${initrd}/initrd \
      -append "console=ttyS0 quiet loglevel=0 panic=-1" \
      -drive file=${disk},if=virtio,format=raw,readonly=on \
      -drive file="$scratch/disk",if=virtio,format=raw,cache=unsafe \
      -drive file="$scratch/list",if=virtio,format=raw,readonly=on </dev/null
  '';
}
