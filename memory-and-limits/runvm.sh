#!/bin/bash
# usage: runvm.sh <kernel name in /home/user/kb> <check name...>; boots distro VM checks on a trial kernel, no nix test build
# run from the distro worktree; HOSTDIST overrides the host library (default: the worktree's machine package)
k=$1; shift
for c in "$@"; do
  drv=$(nix path-info --derivation .#checks.x86_64-linux.$c 2>/dev/null)
  cmd=$(nix derivation show "$drv" | jq -r '[..|.buildCommand?|select(.!=null)][0]')
  disk=$(grep -oE '/nix/store/[^ ]+' <<<"$(grep 'disk-0.img' <<<"$cmd" | head -1)")
  runner=$(grep -oE '/nix/store/[^ ]+run-test.js' <<<"$cmd"); mach=$(grep -oE '/nix/store/[^ ]+/dist/machine/index.js' <<<"$cmd")
  initrd=$(grep -A1 'dist/machine/index.js' <<<"$cmd" | tail -1 | grep -oE '/nix/store/[^ ]+')
  # An empty path would copy the root directory.
  if [ -z "$disk" ] || [ -z "$mach" ] || [ -z "$initrd" ]; then echo "no such check: $c"; continue; fi
  cpus=$(grep -oE '\-\-cpus [0-9]+' <<<"$cmd" | cut -d' ' -f2)
  nix develop .#checks.x86_64-linux.$c -c true >/tmp/runvm-inputs.log 2>&1 || { grep -m5 error: -A3 /tmp/runvm-inputs.log; continue; }
  w=/tmp/vm-$k-$c; rm -rf $w; mkdir -p $w/m
  cp -r "${HOSTDIST:-${mach%/dist/machine/index.js}}"/. $w/m; chmod -R u+w $w/m
  cp /home/user/kb/$k/vmlinux.wasm $w/m/vmlinux.wasm
  cp "$disk" $w/disk.img; chmod u+w $w/disk.img
  extra=(); for x in $(grep -E '^cp /nix/store/[^ ]+ disk-[1-9]' <<<"$cmd" | cut -d' ' -f2); do f=$w/extra${#extra[@]}.img; cp "$x" $f; chmod u+w $f; extra+=($f); done
  node=$(command -v node)
  s=$(date +%s.%N)
  timeout -k 5 ${T:-150} "$node" "$runner" --cpus $cpus --timeout ${T:-120} $w/m/dist/machine/index.js "$initrd" $w/disk.img "${extra[@]}" >$w/log 2>&1; st=$?
  printf '%-10s %-40s exit=%s %.1fs\n' "$k" "$c" $st "$(echo "$(date +%s.%N)-$s"|bc)"
  if [ $st -ne 0 ] || [ -n "$V" ]; then tail -${N:-15} $w/log; fi
  rm -f $w/*.img
done
