#!/usr/bin/env bash
# Gated Node queue (idle CPUs 0-7 before and after every boot).
cd /var/tmp/2026-12-22-mmu-spawn
r() { echo "$(date +%T) start $1 load $(cut -d' ' -f1 /proc/loadavg)"; bin/run.sh "$@"; echo "$(date +%T) end $1"; }
for a in stock mmu; do for k in fork_nop fork_bbtrue spawn_nop; do export TRACE=$PWD/results/trace-$a-$k.jsonl; r g-trace-$a-$k spawn $k $a-trace 1 1; done; done; unset TRACE
r g-spawn spawn spawn_nop,spawn_bbtrue,fork_nop,fork_bbtrue,fork_exit,cvm_exit,ballast32,fork_exit,fork_nop stock,mmu,p409,p421,p425 3 1
r g-addback spawn fork_nop,fork_bbtrue,fork_exit stock,mmu,mmu-copy,mmu-succ,mmu-both 3 1
r g-macro macro exec200,configure stock,mmu,p425,p425ash 5 3
r g-z1 macro z1 stock-cc,mmu-cc,p409-cc,p425-cc,p425ash-cc 4 3
echo queue done
