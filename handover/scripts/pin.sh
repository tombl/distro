#!/bin/bash
# pin.sh <worktree> <rev> <hash>: point a throwaway distro worktree at a kernel commit
cd /home/user/workspace/$1; sed -i -E "s|rev = \"[0-9a-f]{40}\"|rev = \"$2\"|; s|^(    hash = )\"[^\"]*\"|\1\"$3\"|" distro/by-name/linux/package.nix; git commit -qam "test: kernel ${2:0:12} [skip ci]"
