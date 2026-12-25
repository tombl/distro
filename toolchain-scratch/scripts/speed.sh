#!/usr/bin/env bash
# main 9c96aed (distro-lite-old) against #588 at 3047b24 (distro-588-scratch), alternating.
W=/home/user/workspace; declare -A D
for t in distro-lite-old distro-588-scratch; do for c in coreutils-check-speed basic-init-check-focus-bench; do D[$t,$c]=$(cd $W/$t; nix eval --raw ".#checks.x86_64-linux.$c.drvPath" 2>/dev/null); echo "DRV $t $c ${D[$t,$c]}"; done; done
for i in $(seq "$1"); do for t in distro-lite-old distro-588-scratch; do for c in coreutils-check-speed basic-init-check-focus-bench; do
 x=${D[$t,$c]}; re=; nix path-info "$x^*" >/dev/null 2>&1 && re=--rebuild
 nix build --no-link -L $re "$x^*" 2>&1 | grep --line-buffered -oE 'BENCH .*|SPEED .*|vm test (guest failure|fail).*|error: .*|building .*' | sed -u "s/^/$t /"; done; done; echo "ROUND $i $(date -u +%T)"; done
echo "SPEEDDONE $(date -u +%T)"; sleep infinity
