#!/usr/bin/env bash
cd /var/tmp/2026-12-22-mmu-spawn
r() { echo "$(date +%T) start $1"; bin/run.sh "$@"; echo "$(date +%T) end $1"; }
r d-cache-node spawn spawn_nop,spawn_bbtrue,cvm_exit stock,stock-hot,mmu 3 1
for b in firefox chromium; do
r d-cache-$b spawn spawn_nop,spawn_bbtrue,fork_bbtrue,cvm_exit stock-$b,stock-hot-$b,mmu-$b 3 1
r d-macro-$b macro exec200,configure mmu-$b,p425-$b,p425ash-$b,p425ashsparse-$b 3 3
done
echo queue done
