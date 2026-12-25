#!/usr/bin/env bash
# After the timing rows: old musl, the first fix (66a1411f), then the current musl-lite worktree.
W=/home/user/workspace; B=$W/repo/.amp/in/orb-backup; T=distro/by-name/basic-init/tests
echo "START $(date -u +%T)"
for t in distro-lite-old distro-lite-fix; do cp $B/lite/v-*.c $W/$t/$T/; cp $W/distro-lite/$T/{brk,user-memory-rlimit}.c $W/$t/$T/; git -C $W/$t add -A -f distro/by-name/basic-init; done
run() { cd $W/$1; l=/tmp/lite2-$3-$2.log; timeout 1500 nix build --no-link -L ".#checks.x86_64-linux.basic-init-check-$2" >$l 2>&1; echo "== $3 $2: exit $?"; grep -oE 'HUGE .*|LOCK .*|test failed.*|vm test (passed|fail.*)|RuntimeError.*|error: [^C].*' $l | uniq; }
for c in brk user-memory-rlimit v-overlap v-huge v-huge-3g; do run distro-lite-old $c old; done
for c in v-huge v-huge-3g; do run distro-lite-fix $c first; done
echo "BUILDING $(date -u +%T)"
cp $W/musl-lite/src/malloc/lite_malloc.c $W/distro-lite-fix/distro/by-name/musl/src/src/malloc/; git -C $W/distro-lite-fix add -A -f distro/by-name/musl
for c in brk brk-3g user-memory-rlimit v-overlap v-huge v-huge-3g v-lock malloc malloc-thread malloc-failure user-memory-growth boot threads; do run distro-lite-fix $c new; done
echo "LITE2DONE $(date -u +%T)"
