#!/bin/bash
# interleaved rounds of acct-bench.c; run from wt/pin: bench.sh <rounds> <kernel>...
S=$(dirname "$(realpath "$0")"); n=$1; shift; ks=("$@"); : >/tmp/bench.log
for r in $(seq 1 $n); do
  for k in "${ks[@]}"; do V=1 N=400 T=100 $S/runvm.sh $k basic-init-check-zz-bench 2>&1 | grep -aE 'BENCH|exit=' | sed "s/^/$r $k /" >>/tmp/bench.log; done
  ks=("${ks[@]:1}" "${ks[0]}")
done; echo ALLDONE >>/tmp/bench.log
