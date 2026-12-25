#!/bin/bash
# kcheck-config.sh <linux rev>: kcmp on #613's own host code, then all three checks with the config_written host half applied
B=/home/user/workspace/repo/.amp/in/orb-backup
cd /home/user/workspace/distro-check || exit 1
git checkout -q -- .
rev=$1; h=$(nix flake prefetch --json github:tombl/linux/$rev 2>/dev/null | jq -r .hash)
sed -i "s|rev = \"be70ec[0-9a-f]*\"|rev = \"$rev\"|; s|hash = \"sha256-/LvqUlbt[^\"]*\"|hash = \"$h\"|" distro/by-name/linux/package.nix
echo "######## $rev $h $(git diff --shortstat)"
run() { nix build .#checks.x86_64-linux.$2 -L > /tmp/kcheck-$1-$2.log 2>&1; echo "$1 $2 exit $? $(grep -oE 'ℹ (pass|fail) [0-9]+' /tmp/kcheck-$1-$2.log | tr '\n' ' ')"; }
run plainhost kselftests-check-kcmp
git apply $B/patches/host-config-written.patch
for c in lowland-check-tests-integration ltp-check-filesystem kselftests-check-kcmp; do run newhost $c; done
git checkout -q -- .
echo KCHECK DONE
