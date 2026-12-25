#!/bin/sh
# usage: run-vm.sh; runs vm-checks.txt in batches of 12, deleting the unused 256 MB test images between them
clean() { ls -d /nix/store/*-test-system.ext4 2>/dev/null | xargs -r -n1 nix-store --delete >/dev/null 2>&1; }
clean; df -h /nix | tail -1
xargs -n12 < .amp/in/orb-backup/vm-checks.txt | while read -r batch; do
  nix build --keep-going --no-link -L $(for c in $batch; do echo ".#checks.x86_64-linux.$c"; done) >>/tmp/vm.log 2>&1 </dev/null
  echo "exit=$? free=$(df -h --output=avail /nix | tail -1) $batch"
  clean
done
echo finished
