#!/usr/bin/env bash
# run.sh first last : paired boots of x-today and x-today-oz, order swapped each round; results in /tmp/f/results.tsv
for i in $(seq $1 $2); do
  if ((i % 2)); then ks="x-today x-today-oz"; else ks="x-today-oz x-today"; fi
  for k in $ks; do
    cp -L /tmp/f/disk /tmp/f/d.img; chmod u+w /tmp/f/d.img
    /tmp/f/node/bin/node /tmp/f/runner/run-test.js --cpus 1 --timeout 280 /tmp/f/m/$k/dist/machine/index.js /tmp/f/initramfs /tmp/f/d.img 2>&1 | tr -d '\r' >/tmp/f/last-$k.log
    grep -aq '^bench done' /tmp/f/last-$k.log || { echo "$k round $i incomplete: $(tail -2 /tmp/f/last-$k.log)"; continue; }
    grep -a '^bench files' /tmp/f/last-$k.log | awk -v k=$k -v i=$i '{print k"\t"i"\t"$2"\t"$3}' >>/tmp/f/results.tsv
  done
done
echo FILESDONE $(date -u +%T)
