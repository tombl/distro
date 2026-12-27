#!/bin/sh
# mkimg.sh ROOT OUT.erofs: init finds the root filesystem by its label
exec nix shell nixpkgs#erofs-utils -c mkfs.erofs --all-root -T0 -x-1 -L "${LABEL:-LOWLAND_ROOT}" --quiet "$2" "$1"
