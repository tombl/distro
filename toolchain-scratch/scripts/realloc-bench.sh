#!/usr/bin/env bash
# Alternates the benchmark guest between the old and the new musl.
run(){ cd /home/user/workspace/$1; re=; nix path-info "$2^*" >/dev/null 2>&1 && re=--rebuild; nix build --no-link -L $re "$2^*" 2>&1 | grep -oE 'BENCH .*|CAPACITY .*|vm test (passed|fail.*)|error:.*' | sed "s/^/$1 /"; }
d(){ cd /home/user/workspace/$1; nix eval --raw ".#checks.x86_64-linux.basic-init-check-$2.drvPath" 2>/dev/null; }
A=$(d distro-base realloc-bench); B=$(d distro-maps realloc-bench)
for i in $(seq "${1:-6}"); do run distro-base $A; run distro-maps $B; done; echo FINISHED
