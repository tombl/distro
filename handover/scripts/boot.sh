#!/bin/bash
# boot.sh <distro worktree> <check> [cpus]: run one VM check outside Nix, with full stack traces
here=$(cd $(dirname $0);pwd); cd "$1"; cmd=$(nix derivation show ".#checks.x86_64-linux.$2" 2>/dev/null | jq -r '.. | .buildCommand? // empty')
img=$(grep -o '/nix/store/[^ ]*\.ext4' <<<"$cmd"|head -1); runner=$(grep -o '/nix/store/[^ ]*run-test.js' <<<"$cmd"|head -1)
mach=${MACHINE:-$(grep -o '/nix/store/[^ ]*machine/index.js' <<<"$cmd")}; cpio=$(grep -o '/nix/store/[^ ]*\.cpio' <<<"$cmd")
DRV=$(nix path-info --derivation ".#checks.x86_64-linux.$2" 2>/dev/null) $here/drv.sh "$img" "$cpio"
d=$(mktemp -d); cp $img $d/d.img; chmod u+w $d/d.img
node=$(ls -d /nix/store/*-nodejs-26*/bin/node | head -1)
$node --stack-trace-limit=60 $runner --cpus ${3:-1} --timeout 120 $mach $cpio $d/d.img 2>&1; echo "status $?"; rm -r $d
