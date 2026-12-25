#!/usr/bin/env bash
W=/home/user/workspace; B=$W/repo/.amp/in/orb-backup
cd $W/distro-maps; nix build --no-link .#checks.x86_64-linux.basic-init-check-malloc >/tmp/all-build.log 2>&1; echo "BUILT $(date -u +%T)"
bash $B/maps-focus.sh 8; echo "BENCHED $(date -u +%T)"
bash $B/maps-final.sh
for c in malloc-failure brk clone-memory-limit user-memory-growth user-memory-rlimit remote-memory pthread-getattr-main clone-multithreaded-no-vm posix-spawn-stress spawn-stop cancel-blocked setjmp; do echo "== maps $c"; cd $W/distro-maps; nix build --no-link -L .#checks.x86_64-linux.basic-init-check-$c 2>&1 | grep -oE 'test failed.*|vm test (passed|fail.*)' | sort -u; done; echo "ALLDONE $(date -u +%T)"
