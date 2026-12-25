F=packages/lowland/src/devices/gpu.ts
run(){ cmp -s /tmp/gpu.ts $F && echo UNCHANGED; (cd packages/lowland && timeout 30 node --test src/devices/gpu.test.ts) 2>&1 | grep -E '^(✔|✖)' | sort -u; cp /tmp/gpu.ts $F; }
echo "== original"; run
echo "== no fence order"; sed -i 's/const earlier = fenced ? .*/const earlier = undefined as Promise<void> | undefined;/' $F; run
echo "== one timeline for all"; sed -i 's/header.flags & FLAG_RING_IDX ? .* : "device"/"device"/' $F; run
echo "== no isolation"; sed -i 's/ || !contexts?.has(context_id)//' $F; run
echo "== attach without context"; sed -i '/if (!this.#contexts.has(context_id)) return Response.ERR_INVALID_CONTEXT_ID;/d' $F; run
