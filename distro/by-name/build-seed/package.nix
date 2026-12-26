# What packages/lowland/src/pkgs builds everything else with, as one EROFS image
# each: Clang with musl and libc++, and BusyBox. `node
# packages/lowland/ci/packages.ts seed` checks them against the ones the recipes
# ask for.
{
  busybox,
  clang,
  pkgs,
}:

let
  # Links are kept apart from the store's own, which may share equal files.
  image = name: package: ''
    cp --archive --no-preserve=links,ownership ${package} ${name}
    chmod --recursive u+w ${name}
    rm --recursive --force ${name}/nix-support
    mkfs.erofs --all-root --all-time -T 0 -U 00000000-0000-0000-0000-000000000000 -x-1 \
      $out/${name}.erofs ${name}
  '';
  # The recipes install everything in /usr.
  merged-busybox = pkgs.runCommand "busybox-usr" { } ''
    mkdir --parents $out/usr/bin
    cp ${busybox}/bin/busybox $out/usr/bin/
    for link in $(find ${busybox}/ -type l -printf '%f\n'); do
      ln --symbolic busybox $out/usr/bin/$link
    done
  '';
in
pkgs.runCommand "build-seed"
  {
    nativeBuildInputs = [ pkgs.erofs-utils ];
    # What recipes start from, not a package to install.
    meta.hydraPlatforms = [ ];
  }
  ''
    mkdir $out
    ${image "clang" clang}
    ${image "busybox" merged-busybox}
  ''
