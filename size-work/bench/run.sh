#!/usr/bin/env bash
# run.sh rounds kernel... : interleaved bench runs; raw lines go to /tmp/b/results.tsv
r=$1; shift; mkdir -p /tmp/b/m
for k in "$@"; do rm -rf /tmp/b/m/$k; cp -rL /tmp/b/machine/. /tmp/b/m/$k; chmod -R u+w /tmp/b/m/$k; cp -L /tmp/k/$k/vmlinux.wasm $(find /tmp/b/m/$k -name vmlinux.wasm); done
for i in $(seq $r); do for k in "$@"; do
  cp -L /tmp/b/disk /tmp/b/d.img; chmod u+w /tmp/b/d.img
  /tmp/b/node/bin/node /tmp/b/runner/run-test.js --cpus ${CPUS:-1} --timeout 280 /tmp/b/m/$k/dist/machine/index.js /tmp/b/initramfs /tmp/b/d.img 2>&1 | tr -d '\r' >/tmp/b/last-$k.log
  grep -a '^bench ' /tmp/b/last-$k.log | awk -v k=$k -v i=$i '{print k"\t"i"\t"$2"\t"$3"\t"$4}' >>/tmp/b/results.tsv
  grep -aq '^bench done' /tmp/b/last-$k.log || echo "$k round $i incomplete: $(tail -2 /tmp/b/last-$k.log)"
done; done
