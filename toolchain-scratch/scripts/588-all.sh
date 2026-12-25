#!/usr/bin/env bash
# Every check of #588 except the two that need the guest's own Clang, one at a time.
cd /home/user/workspace/distro-588; echo "BEGIN $(git rev-parse HEAD) $(date -u +%T)"
total=$(wc -l < /tmp/588-ok); i=0
mapfile -t names < /tmp/588-ok
for n in "${names[@]}"; do i=$((i+1)); nix build --no-link -L ".#checks.x86_64-linux.$n" </dev/null >/tmp/588c-$n.log 2>&1; r=$?; echo "$i/$total $n exit $r $(date -u +%T)"; done
echo "ALLCHECKED $(date -u +%T)"; sleep infinity
