#!/bin/bash
# Usage: inotify.sh <distro tree>. Final .config of both kernel builds, then the checks, one at a time.
cd "$1"
for d in false true; do s=$SECONDS
  o=$(nix build --impure --no-link --print-out-paths -L --expr "import $(dirname "$(realpath "$0")")/inotify-config.nix { tree = \"$1\"; debug = $d; }" 2>/tmp/inotify-debug-$d.log) && r=PASS || r=FAIL
  echo "debug=$d $r $((SECONDS-s))s $o $(grep -hE '^CONFIG_(INOTIFY_USER|IP_PNP_DHCP|DEBUG_KERNEL|PROVE_LOCKING|KASAN|DEBUG_INFO)=' $o/config | tr '\n' ' ') $(stat -c%s $o/vmlinux.wasm)"
done
for c in ${CHECKS:-lowland-check-tests-integration formatting lowland-check-agent-abi linux-check-headers runner-check-tests browser-tests-check-chromium browser-tests-check-firefox browser-tests-check-webkit}; do s=$SECONDS; nix build --no-link -L .#checks.x86_64-linux.$c >/tmp/inotify-$c.log 2>&1 && r=PASS || r=FAIL; echo "$c $r $((SECONDS-s))s"; done
echo INOTIFY DONE
