F=packages/lowland/src/devices/gpu.ts; cp $F /tmp/gpu.ts
run(){ cmp -s /tmp/gpu.ts $F && echo UNCHANGED; (cd packages/lowland && node --test --test-force-exit --test-name-pattern="a transfer" src/devices/gpu.test.ts) 2>&1 | grep -E '^✔|^✖ a' | sort -u; cp /tmp/gpu.ts $F; }
echo "== no x"; sed -i 's/ - y \* layout.stride - x \* 4;/ - y * layout.stride;/' $F; run
echo "== no y"; sed -i 's/ - y \* layout.stride - x \* 4;/ - x * 4;/' $F; run
echo "== offset ignored"; sed -i 's/const origin = Number(offset) - y \* layout.stride - x \* 4;/const origin = Number(offset) \* 0 + 4;/' $F; run
time (cd packages/lowland && node --test --test-name-pattern=nothing src/devices/block.test.ts | tail -1)
