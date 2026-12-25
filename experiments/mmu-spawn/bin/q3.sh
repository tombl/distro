#!/usr/bin/env bash
cd /var/tmp/2026-12-22-mmu-spawn
r() { echo "$(date +%T) start $1"; bin/run.sh "$@"; echo "$(date +%T) end $1"; }
r c-size spawn fork_exit,ballast4,fork_exit,ballast4,fork_exit,ballast8,fork_exit,ballast16,fork_exit stock,mmu,p425,p425sparse 3 1
r c-spawn spawn spawn_nop,spawn_bbtrue,fork_nop,fork_bbtrue,fork_exit mmu,mmun,p425,p425sparse 3 1
r c-macro macro exec200,configure mmu,mmun,p425,p425sparse,p425ash,p425ashsparse 5 3
echo queue done
