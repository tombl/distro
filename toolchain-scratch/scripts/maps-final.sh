#!/usr/bin/env bash
W=/home/user/workspace
for d in maps; do git -C $W/distro-$d add -A -f distro/by-name/basic-init; cd $W/distro-$d
for c in malloc-failure malloc-failure-control maps-vm-child maps-stress realloc-large malloc malloc-thread; do echo "== $d $c"; nix build --no-link -L .#checks.x86_64-linux.basic-init-check-$c 2>&1 | grep -oE 'test failed.*|vm test (passed|fail.*)|HUNG.*|OK .*|REUSE.*|error: [^C].*|cached' | sort -u; done; done; echo FINALDONE
