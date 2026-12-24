# What the workload benchmark compares the guest with: the same programs for
# this machine, as `bin/`, and a virtual machine that boots to a shell.
# Clang is this repository's native build, with the guest's sysroot, so both
# sides compile the same code for the same target.
{
  pkgs,
  llvm-toolchain,
  sysroot,
}:

let
  # Static, as the guest's programs are.
  bench = pkgs.pkgsStatic.runCommandCC "bench" { } ''
    mkdir -p $out/bin
    $CC -O2 -static ${./bench.c} -o $out/bin/bench
  '';
  busybox = pkgs.pkgsStatic.busybox;
  init = pkgs.writeScript "init" ''
    #!/bin/busybox sh
    /bin/busybox mount -t devtmpfs none /dev
    /bin/busybox mount -t proc none /proc
    /bin/busybox mount -t tmpfs none /tmp
    exec /bin/busybox sh -i </dev/ttyS0 >/dev/ttyS0 2>&1
  '';
  initramfs = pkgs.runCommand "initramfs" { nativeBuildInputs = [ pkgs.cpio ]; } ''
    mkdir -p root/{bin,dev,proc,tmp}
    cp ${busybox}/bin/busybox root/bin/
    cp ${init} root/init
    cd root
    find . | cpio --create --format=newc --reproducible >$out
  '';
in
pkgs.runCommand "workload-bench-native" { } ''
  mkdir -p $out/bin $out/compiler
  ln -s ${busybox}/bin/* $out/bin/
  for program in ${pkgs.gnumake}/bin/make ${pkgs.gitMinimal}/bin/* ${pkgs.apk-tools}/bin/apk ${bench}/bin/bench; do
    ln -sf $program $out/bin/
  done
  # Ahead of the rest, since BusyBox has an ar of its own.
  for name in cc c++ clang ar ranlib llvm-ar llvm-ranlib wasm-ld ld; do
    if [ -e ${llvm-toolchain}/bin/$name ]; then ln -s ${llvm-toolchain}/bin/$name $out/compiler/$name; fi
  done
  [ -e $out/compiler/ranlib ] || ln -s ${llvm-toolchain}/bin/llvm-ranlib $out/compiler/ranlib
  ln -s ${sysroot} $out/sysroot
  ln -s ${pkgs.bubblewrap}/bin/bwrap $out/bwrap
  ln -s ${pkgs.qemu_kvm}/bin/qemu-system-x86_64 $out/qemu
  ln -s ${pkgs.linux}/bzImage $out/bzImage
  ln -s ${initramfs} $out/initramfs
''
