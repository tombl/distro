#!/bin/sh
# kb.sh <commit-ish>:<name>...
here=$(dirname "$(realpath "$0")")
cd /home/user/workspace/wt/pin # a distro checkout
export HOSTCC_BIN=$(nix eval --raw --impure --expr '(import (builtins.getFlake (toString ./.)).inputs.nixpkgs {}).llvmPackages_22.clang' 2>/dev/null)/bin/clang
exec nix develop .#linux -c sh "$here/kbuild.sh" "$@"
