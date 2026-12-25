#!/usr/bin/env bash
# compare.sh REF LOG TEST...: compares a guest's log with native QEMU's answers.
# REF/TEST.rc holds "status md5-of-stdout" from qemu-user on the host.
ref=$1 log=$2
shift 2
same=0
for t; do
  want=$(cat "$ref/$t.rc")
  line=$(grep "^::T $t " "$log" | head -1 | tr -d '\r')
  if [ "$want" = "$(cut -d' ' -f3-4 <<<"$line")" ]; then
    same=$((same + 1))
  else echo "DIFF $t: want ${want%% *}, got $(cut -d' ' -f3- <<<"$line" | cut -c1-200)"; fi
done
echo "$same of $# as native QEMU"
[ $same = $# ]
