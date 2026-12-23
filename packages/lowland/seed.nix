# The build seed is the image lowland/pkgs takes from Nix. Packages
# start with this tree, their dependencies and the source at /build.
# After changing the seed, build it with `nix build .#build-seed` and
# update the pin in packages/lowland/src/pkgs/lib/seed.ts.
{
  apk-tools,
  busybox,
  clang,
  erofs-utils,
  make,
  mkImage,
  patch,
  xz,
}:

mkImage {
  name = "lowland-build-seed";
  # Uncompressed: the guest kernel fails to read the last cluster of
  # clang's 99 MB binary from a deflate image ("too much compressed data").
  compression = "none";
  packages = [
    apk-tools
    busybox
    clang
    erofs-utils
    make
    patch
    xz
  ];
}
