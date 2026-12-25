#!/usr/bin/env bash
cd /home/user/workspace/distro-588-tests; echo "HEAD $(git rev-parse HEAD)"
for c in cancel-blocked realloc-large spawn-stop malloc-failure; do nix build --no-link -L ".#checks.x86_64-linux.basic-init-check-$c" >/tmp/f3-$c.log 2>&1; echo "$c exit $? $(date -u +%T) $(grep -oE 'test failed.*|vm test (passed|fail.*)' /tmp/f3-$c.log | tr '\n' ' ')"; done; echo "FINAL3DONE"
bash /home/user/workspace/repo/.amp/in/orb-backup/speed.sh 8 >> /tmp/speed.log 2>&1
