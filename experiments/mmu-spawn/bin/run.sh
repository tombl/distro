#!/usr/bin/env bash
# run.sh TAG SUITE NAMES ARMS ROUNDS REPS : one interleaved run on CPUs 0-7, gated on idle cores, 6 GiB memory cap.
# On a shared machine set LOCK=/path; it is held per boot, not while waiting.
set -euo pipefail
cd /var/tmp/2026-12-22-mmu-spawn
exec systemd-run --user --scope --quiet -p MemoryMax=6G -p MemorySwapMax=512M node harness/bench.mjs --suite "$2" --names "$3" --arms "$4" --rounds "$5" --reps "$6" --cpus 0-7 --out results/"$1" > logs/"$1".log 2>&1
