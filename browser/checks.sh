#!/bin/bash
# REPO=~/distro [REF=branch] [ENGINES="chromium firefox webkit"] [CPUS=2] browser/checks.sh CHECK...
# Runs the disks of REPO's VM checks in every engine, one after another. Logs go to $LOGS (/tmp).
cd "$(dirname "$0")"; : "${REPO:?set it to a tombl/distro checkout}"; . ./env
LOGS=${LOGS:-/tmp} failed=0
flake="git+file://$REPO?ref=refs/heads/${REF:-$(git -C "$REPO" branch --show-current)}"
for check in "$@"; do
  disk=$(nix derivation show "$flake#checks.x86_64-linux.$check" 2>/dev/null | grep -o '/nix/store/[a-z0-9]*-[^"]*ext4[^" ]*' | grep -v drv | sort -u | head -1)
  [ -n "$disk" ] || { echo "$check: no disk"; failed=1; continue; }
  [ -e "$disk" ] || nix build --no-link "$flake#checks.x86_64-linux.$check" 2>/dev/null
  for engine in ${ENGINES:-chromium firefox webkit}; do
    "$NODE" run.mjs $engine ${CPUS:-2} 900 "$disk" >"$LOGS/b-$check-$engine.log" 2>&1 || failed=1
    echo "$check $(tail -1 "$LOGS/b-$check-$engine.log" | cut -c1-300)"
  done
done
exit $failed
