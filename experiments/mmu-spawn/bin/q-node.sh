#!/usr/bin/env bash
# Node queue: starts once the first spawn run has released the lock.
cd /var/tmp/2026-12-22-mmu-spawn
flock /var/tmp/lowland-perf-prs/bench-0-7.lock cp build/next/ubench build/wasm32/ubench
r() { echo "$(date +%T) start $1 load $(cut -d' ' -f1 /proc/loadavg)"; bin/run.sh "$@"; echo "$(date +%T) end $1"; }
r node-ballast spawn fork_exit,ballast32,fork_exit,fork_nop stock,mmu,p421,p425 3 1
r node-addback spawn fork_nop,fork_bbtrue,fork_exit,spawn_bbtrue stock,mmu,mmu-copy,mmu-succ,mmu-both 3 1
for a in stock mmu; do for k in fork_nop fork_bbtrue spawn_bbtrue; do export TRACE=$PWD/results/trace-$a-$k.jsonl; bin/run.sh trace-$a-$k spawn $k $a-trace 1 1; done; done; unset TRACE
r node-z1-a macro z1 stock-cc,mmu-cc,p409-cc,p425-cc 1 3
r node-macro macro exec200,configure stock,mmu,p421,p425 5 3
r node-z1-b macro z1 p425-cc,mmu-cc,stock-cc,p409-cc 3 4
echo queue done
