#!/usr/bin/env bash
for r in 1 2; do
  .amp/in/orb-backup/webkit-old.sh wasm /home/user/workspace/wt/distro 6 12 > /tmp/wk/old-without-$r.log 2>&1
  .amp/in/orb-backup/webkit-old.sh fc2 /home/user/workspace/wt/distro109 6 12 > /tmp/wk/old-with-$r.log 2>&1
done
