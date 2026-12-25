#!/usr/bin/env bash
# Builds $OUT/blink (stock), $OUT/blink-weval, $OUT/init and $OUT/linked.wasm, which weval reads.
#   BLINK    Blink's source with packages/lowland/src/pkgs/blink/patches applied
#            and ./configure run as in the recipe
#   LLVM     bin directory of our toolchain
#   SYSROOT  our musl sysroot, with <sys/tmap.h>
#   WEVAL    our weval's prefix, with bin/weval and include/weval.h
#   CHUNK    directory of weval-chunk.h
set -euo pipefail
cd "$(dirname "$0")"
OUT=${OUT:-out}
mkdir -p "$OUT/gen" "$OUT/obj" "$OUT/new"
flags=(--target=wasm32-unknown-linux-musl --sysroot="$SYSROOT" -pthread -O2 -fno-common -DNDEBUG -w
  -I"$BLINK" -include build.h
  -D_GNU_SOURCE -D_DEFAULT_SOURCE -D_BSD_SOURCE -D_FILE_OFFSET_BITS=64)

# Stock Blink is the interpreter for everything that isn't specialised.
for source in "$BLINK"/blink/*.c; do
  name=$(basename "$source" .c)
  case $name in blinkenlights | oneoff | compress) continue ;; esac
  while (($(jobs -rp | wc -l) >= 3)); do wait -n; done
  "$LLVM/clang" "${flags[@]}" -c "$source" -o "$OUT/obj/$name.o" &
done
wait
# No -O here: clang would run wasm-opt, which drops the names that exports.py needs.
link=(--target=wasm32-unknown-linux-musl --sysroot="$SYSROOT" -pthread
  -Xlinker --max-memory=1073741824 -Xlinker -z -Xlinker stack-size=1048576)
"$LLVM/clang" "${link[@]}" "$OUT"/obj/*.o -o "$OUT/blink"
"$LLVM/clang" "${flags[@]}" init.c -o "$OUT/init"

# jit.c has the main loop instead.
sed 's/^void Actor(/void StockActor(/' "$BLINK/blink/machine.c" >"$OUT/new/machine.c"
"$LLVM/clang" "${flags[@]}" -iquote "$BLINK/blink" -c "$OUT/new/machine.c" -o "$OUT/new/machine.o"

# The annotated copies get their own names, so both can be in one program.
python3 -I annotate.py "$BLINK" "$OUT/gen"
for f in flags alu alu1 alu2 alui modrm bus stack machine address; do
  "$LLVM/llvm-nm" --defined-only --extern-only "$OUT/obj/$f.o"
done | awk '{ print "#define " $3 " W" $3 }' | sort -u >"$OUT/names.h"
"$LLVM/clang" "${flags[@]}" -iquote "$BLINK/blink" -iquote "$OUT" -I"$WEVAL/include" -I"$CHUNK" \
  -fno-jump-tables -emit-llvm -c core.c -o "$OUT/new/core.bc"
# The wasm backend's optimizer needs minutes for one function this big.
"$LLVM/clang" "${flags[@]}" -x ir -Xclang -disable-llvm-passes -O0 -c "$OUT/new/core.bc" -o "$OUT/new/core.o"
mapfile -t stock < <(find "$OUT/obj" -name '*.o' ! -name machine.o)
"$LLVM/clang" "${link[@]}" "$OUT"/new/*.o "${stock[@]}" -o "$OUT/raw.wasm"
python3 -I exports.py "$OUT/raw.wasm" "$OUT/linked.wasm"
"$WEVAL/bin/weval" prepare -i "$OUT/linked.wasm" -o "$OUT/blink-weval"
