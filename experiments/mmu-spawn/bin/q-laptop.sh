#!/usr/bin/env bash
cd /var/tmp/2026-12-22-mmu-spawn
r() { echo "$(date +%T) start $1 load $(cut -d' ' -f1 /proc/loadavg)"; bin/run.sh "$@"; echo "$(date +%T) end $1"; }
for a in stock mmu; do for k in fork_nop fork_bbtrue spawn_nop; do export TRACE=$PWD/results/b-trace-$a-$k.jsonl; r b-trace-$a-$k spawn $k $a-trace 1 1; done; done; unset TRACE
r b-spawn spawn spawn_nop,spawn_bbtrue,fork_nop,fork_bbtrue,fork_exit,cvm_exit,ballast32,fork_exit,fork_nop stock,mmu,mmun,p409,p418,p419,p420,p421,p425 3 1
r b-addback spawn fork_nop,fork_bbtrue,fork_exit,spawn_bbtrue stock,mmu,mmu-copy,mmu-succ,mmu-both 3 1
r b-macro macro exec200,configure stock,mmu,p425,p425ash 5 3
r b-z1 macro z1 stock-cc,mmu-cc,p409-cc,p425-cc,p425ash-cc 5 3
echo queue done
