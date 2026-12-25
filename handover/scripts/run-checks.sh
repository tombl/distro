#!/bin/bash
# run-checks.sh <worktree> <tag>: every check, one at a time; result per check in /tmp/results/<tag>.tsv, logs beside it
cd "$1"; t=/tmp/results/$2; mkdir -p $t
export NIX_CONFIG="max-jobs = 1"
for c in ${CHECKS:-$(nix eval --json .#checks.x86_64-linux --apply builtins.attrNames 2>/dev/null | jq -r '.[]' | grep -vE '^(formatting|by-name)$')}; do
  s=$(date +%s); if nix build --no-link -L ".#checks.x86_64-linux.$c" >$t/$c.log 2>&1; then r=pass; else r=FAIL; fi
  printf '%s\t%s\t%s\n' "$c" $r $(( $(date +%s)-s )) | tee -a /tmp/results/$2.tsv
done; echo done
