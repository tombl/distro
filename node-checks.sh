#!/bin/bash
# REPO=~/distro node-checks.sh BRANCH...: every Zig check of each branch under Node, one after another
LOGS=${LOGS:-/tmp} failed=0
for ref in "$@"; do
  f="git+file://${REPO:?}?ref=refs/heads/$ref"; b=${ref##*/}
  for c in $(nix eval --json "$f#checks.x86_64-linux" --apply builtins.attrNames 2>/dev/null | jq -r '.[]|select(startswith("zig"))'); do
    s=$SECONDS; r=pass; nix build "$f#checks.x86_64-linux.$c" -L --no-link >"$LOGS/n-$b-$c.log" 2>&1 || { r=FAIL failed=1; }
    echo "$b $c $r $((SECONDS-s))s"
  done
done
exit $failed
