#!/usr/bin/env bash
W=/home/user/workspace
declare -A D
for d in base maps; do for b in focus-bench; do cd $W/distro-$d; D[$d,$b]=$(nix eval --raw ".#checks.x86_64-linux.basic-init-check-$b.drvPath" 2>/dev/null); done; done
for i in $(seq "$1"); do for b in focus-bench; do for d in base maps; do
 x=${D[$d,$b]}; re=; nix path-info "$x^*" >/dev/null 2>&1 && re=--rebuild
 nix build --no-link -L $re "$x^*" 2>&1 | grep -oE 'BENCH .*|MOVES .*|CAPACITY .*|test failed.*|vm test fail.*|error:.*' | sed "s/^/distro-$d /"; done; done; echo "ROUND $i"; done; echo ALLDONE
