#!/bin/bash
# Usage: check.sh <distro tree> <vmlinux.wasm> <check>...   Runs checks one at a time.
tree=$1 kernel=$2; shift 2
for c in "$@"; do
  start=$SECONDS
  if nix build --impure --no-link -L --expr "(import $(dirname "$(realpath "$0")")/with-kernel.nix { tree = \"$tree\"; kernel = \"$kernel\"; }).checks.\"$c\"" >/tmp/check-$c.log 2>&1; then r=PASS; else r=FAIL; fi
  echo "$(basename $kernel) $c $r $((SECONDS-start))s $(grep -hE 'test failed|used [0-9]+ us|panic|error:' /tmp/check-$c.log | head -2 | cut -c1-200 | tr '\n' '|')"
done
