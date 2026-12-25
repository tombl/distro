H=$(cd "$(dirname "$0")" && pwd); R=$(git -C "$H" rev-parse --show-toplevel)
for i in $(seq ${1:-9}); do
  if [ $((i % 2)) = 0 ]; then order="main pr"; else order="pr main"; fi
  for w in $order; do d=$R; [ $w = main ] && d=/tmp/main-wt; node $H/speed.ts $d/packages/lowland $w; done
done
echo finished
