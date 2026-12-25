#!/bin/bash
# Usage: each-check.sh <distro tree> <result file>. Every check of the flake, one Nix run each, so
# that unused test disks can be freed between them. Skips the ones the result file has as PASS.
cd "$1"; out=$2; touch "$out"
nix build -o /home/user/.cache/$(basename "$out" .txt)-kernel .#linux 2>/dev/null
for c in $(nix eval --json .#checks.x86_64-linux --apply builtins.attrNames 2>/dev/null | jq -r '.[]'); do
  grep -q "^$c PASS" "$out" && continue
  [ $(df --output=avail -BG / | tail -1 | tr -dc 0-9) -lt 10 ] && nix store gc --max 15G >/dev/null 2>&1
  s=$SECONDS
  nix build --no-link -L ".#checks.x86_64-linux.\"$c\"" >"/tmp/each-$c.log" 2>&1 && r=PASS || r=FAIL
  echo "$c $r $((SECONDS-s))s" >> "$out"
done
echo ALL DONE >> "$out"
