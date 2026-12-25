# The Go seed: Go's compiler, tools and standard library, for recipes that
# build Go programs. A build uses it together with the build seed, for a shell.
#
# It is an EROFS image of just the files a build needs, not an mkImage: its
# hash is what recipes pin, so nothing but a changed tool may change it.
{ go, pkgs }:

pkgs.runCommand "lowland-go-seed.erofs" { nativeBuildInputs = [ pkgs.erofs-utils ]; } ''
  # Uncompressed, for the reason given in seed.nix.
  mkfs.erofs --all-root --all-time -T 0 -U 00000000-0000-0000-0000-000000000000 -x-1 \
    $out ${go}
''
