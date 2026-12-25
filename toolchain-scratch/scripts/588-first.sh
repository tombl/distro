#!/usr/bin/env bash
cd /home/user/workspace/distro-588-scratch; echo "BEGIN $(date -u +%T)"
sleep 1; for c in brk user-memory-rlimit malloc-failure malloc malloc-thread user-memory-growth cancel-blocked realloc-large spawn-stop setjmp sigsetjmp cancellation posix-spawn-stress threads clone-memory-limit; do
 nix build --no-link -L ".#checks.x86_64-linux.basic-init-check-$c" >/tmp/588-$c.log 2>&1; r=$?; echo "== $c exit $r $(date -u +%T) $(grep -oE 'test failed.*|vm test (passed|fail.*)' /tmp/588-$c.log | sort -u | tr '\n' ' ')"; done
echo "FIRSTDONE $(date -u +%T)"; sleep infinity
