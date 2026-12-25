#!/bin/bash
# kcheck.sh <linux rev>...: the distro's guest and filesystem checks on #613's host code, with each kernel pinned in turn
cd /home/user/workspace/distro-check || exit 1
for rev in "$@"; do
  git checkout -q -- distro/by-name/linux/package.nix
  h=$(nix flake prefetch --json github:tombl/linux/$rev 2>/dev/null | jq -r .hash)
  sed -i "s|rev = \"be70ec[0-9a-f]*\"|rev = \"$rev\"|; s|hash = \"sha256-/LvqUlbt[^\"]*\"|hash = \"$h\"|" distro/by-name/linux/package.nix
  echo "######## $rev $h $(git diff --shortstat)"
  for c in lowland-check-tests-integration ltp-check-filesystem kselftests-check-kcmp; do
    nix build .#checks.x86_64-linux.$c -L > /tmp/kcheck-${rev:0:7}-$c.log 2>&1; echo "$c exit $? $(grep -oE 'ℹ (pass|fail) [0-9]+' /tmp/kcheck-${rev:0:7}-$c.log | tr '\n' ' ') $(grep -c 'evaluating\|will be built' /tmp/kcheck-${rev:0:7}-$c.log)"
  done
done
echo KCHECK DONE
