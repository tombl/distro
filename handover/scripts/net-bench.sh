#!/bin/sh
# usage: net-bench.sh <base tree> <new tree> <rounds>; alternates which goes first
(cd "$1/packages/lowland" && node wat.js)
i=0
while [ $i -lt "$3" ]; do
  if [ $((i % 2)) = 0 ]; then order="main new"; else order="new main"; fi
  for w in $order; do
    [ $w = main ] && t=$1 || t=$2
    echo "$i $w $(timeout 120 node .amp/in/orb-backup/net-bench.ts "$t" 2>/tmp/bench.err | tail -1)"
  done
  i=$((i + 1))
done
