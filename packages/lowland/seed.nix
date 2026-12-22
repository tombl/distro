# The build seed is the image lowland/pkgs takes from Nix: Clang with its musl
# and libc++ sysroot, and one BusyBox for a shell. Recipes build every other
# tool from it. After changing the seed, build it and pin the new one, which
# rebuilds every package:
#   nix build .#build-seed
#   node packages/lowland/ci/packages.ts pin result
{
  busybox,
  clang,
  mkImage,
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
mkImage {
  name = "lowland-build-seed";
  # Every build step reads Clang from it.
  compression = "none";
  files = {
    "/bin" = "${tree}/bin";
    "/sbin" = "${tree}/sbin";
    "/usr" = "${tree}/usr";
  };
}
