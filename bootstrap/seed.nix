# The build seed is the image lowland/pkgs takes from Nix: Clang with its musl
# and libc++ sysroot, and one BusyBox for a shell. Recipes build every other
# tool from it. After changing the seed, build it and pin the new one, which
# rebuilds every package:
#   nix build .#build-seed
#   node packages/lowland/ci/packages.ts pin result
{
  busybox,
  clang,
  pkgs,
}:

let
  # Files rather than packages: a new hash rebuilds everything, and apk's
  # database would change it with any package's version or description.
  tree = pkgs.runCommand "lowland-build-seed" { } ''
    mkdir $out
    for package in ${busybox} ${clang}; do
      cp --recursive --no-dereference --no-preserve=ownership $package/. $out
      chmod --recursive u+w $out
    done
    rm --recursive --force $out/nix-support
  '';
in
pkgs.runCommand "lowland-build-seed.erofs" { nativeBuildInputs = [ pkgs.erofs-utils ]; } ''
  # Keep the store's times, which the layout of the image depends on, but not its
  # links: a store that shares equal files would change the image.
  mkdir root
  cp --archive --no-preserve=links ${tree}/{bin,sbin,usr} root
  chmod --recursive u+w root
  mkdir root/{dev,mnt,proc,root,run,sys,tmp}
  chmod 01777 root/tmp

  # Uncompressed, because every build step reads Clang from it.
  mkfs.erofs --all-root --all-time -T 0 -U 00000000-0000-0000-0000-000000000000 -x-1 $out root
''
