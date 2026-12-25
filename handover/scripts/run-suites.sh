#!/bin/sh
# usage: run-suites.sh <check>...; runs each check alone, appends results to suites.txt
for c in "$@"; do
  s=$(date +%s)
  nix build ".#checks.x86_64-linux.$c" -L --no-link >"/tmp/suite-$c.log" 2>&1; r=$?
  echo "$(git rev-parse --short HEAD) $c exit=$r $(($(date +%s) - s))s" | tee -a .amp/in/orb-backup/suites.txt
done
