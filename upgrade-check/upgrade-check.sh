#!/bin/sh
# usage, from the root of the checkout: sh upgrade-check/upgrade-check.sh <fixed commit> <chromium|webkit> [runs]
# Installs main 9c96aed to disk, serves <fixed commit> on the same origin, reopens twice, upgrades.
set -eu
here=$(cd "$(dirname "$0")" && pwd); fix=$1; browser=$2; runs=${3:-1}
work=$(mktemp -d); trap 'git worktree remove --force "$work/main"; git worktree remove --force "$work/fix"; rm -rf "$work"' EXIT
git worktree add -q --detach "$work/main" 9c96aed9
git worktree add -q --detach "$work/fix" "$fix"
for t in main fix; do nix build "git+file://$work/$t#test-assets" -o "$work/assets-$t"; done
ulimit -n 65536 2>/dev/null || true
case $browser in webkit) check=check-webkit ;; *) check=check-site-live ;; esac
failed=0; i=0
while [ $((i += 1)) -le "$runs" ]; do
  log="$here/upgrade-$browser-$i.txt"
  if nix develop ".#checks.x86_64-linux.browser-tests-$check" -c env BROWSER="$browser" node "$here/upgrade-test.mjs" "$PWD" "$work/main" "$(readlink "$work/assets-main")" "$work/fix" "$(readlink "$work/assets-fix")" "$work/out" >"$log" 2>&1
  then echo "$browser run $i PASS"; else echo "$browser run $i FAIL, see $log"; failed=1; fi
done
exit $failed
