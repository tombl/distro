#!/usr/bin/env bash
# One browser at a time.
cd /var/tmp/2026-12-22-mmu-spawn
r() { echo "$(date +%T) start $1"; bin/run.sh "$@"; echo "$(date +%T) end $1"; }
for b in chromium firefox; do
r b-spawn-$b spawn spawn_nop,spawn_bbtrue,fork_nop,fork_bbtrue,fork_exit,cvm_exit,ballast32,fork_exit stock-$b,mmu-$b,p425-$b 3 1
r b-macro-$b macro exec200,configure stock-$b,mmu-$b,p425-$b 3 3
done
echo queue done
