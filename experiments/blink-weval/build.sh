#!/usr/bin/env bash
# Builds the core and its x86-64 test program into $OUT.
#   BLINK    Blink's source with packages/lowland/src/pkgs/blink/patches applied
#            and ./configure run as in the recipe
#   LLVM     bin directory of our toolchain
#   SYSROOT  our musl sysroot
#   WEVAL    weval with its `prepare` and `chunk` commands
set -euo pipefail
cd "$(dirname "$0")"
OUT=${OUT:-out}
WEVAL=${WEVAL:-weval}
mkdir -p "$OUT/gen" "$OUT/obj"
flags=(--target=wasm32-unknown-linux-musl --sysroot="$SYSROOT" -O2 -fno-common -w
  -I"$BLINK" -include "$BLINK/blink/nommu.h" -D_GNU_SOURCE -D_DEFAULT_SOURCE -D_FILE_OFFSET_BITS=64)

# Stock Blink: the interpreter for everything that isn't specialised.
export LLVM OUT; export FLAGS="${flags[*]}"
ls "$BLINK"/blink/*.c | grep -v 'blinkenlights\|oneoff\|compress' |
  xargs -P2 -I{} bash -c '$LLVM/clang $FLAGS -c {} -o $OUT/obj/$(basename {} .c).o'

# The annotated copies get their own names, so both can be in one program.
python3 -I annotate.py "$BLINK" "$OUT/gen"
for f in flags alu alu1 alu2 alui modrm bus stack machine address; do
  "$LLVM/llvm-nm" --defined-only --extern-only "$OUT/obj/$f.o"
done | awk '{ print "#define " $3 " W" $3 }' | sort -u >"$OUT/names.h"

variant() {
  local name=$1
  shift
  "$LLVM/clang" "${flags[@]}" -iquote "$BLINK/blink" -iquote "$OUT" -I"$(dirname "$WEVAL")/include" \
    -fno-jump-tables "$@" -emit-llvm -c core.c -o "$OUT/$name.bc"
  # The wasm backend's optimizer needs minutes for one function this big.
  "$LLVM/clang" "${flags[@]}" -x ir -Xclang -disable-llvm-passes -O0 -c "$OUT/$name.bc" -o "$OUT/$name.o"
  "$LLVM/wasm-ld" --no-entry --gc-sections --import-memory --shared-memory --max-memory=1073741824 \
    --export-table --growable-table --export=__heap_base --unresolved-symbols=import-dynamic \
    --allow-undefined -z stack-size=262144 "$OUT/$name.o" "$OUT"/obj/*.o -o "$OUT/$name.linked.wasm"
  "$WEVAL" prepare -i "$OUT/$name.linked.wasm" -o "$OUT/$name.wasm"
}
variant core -DLAZY=1
variant flat -DLAZY=1 -DTHROUGH=1 -DFLAT=1

"$LLVM/clang" --target=x86_64-linux-gnu -O2 -fno-vectorize -fno-slp-vectorize -ffreestanding -fno-pic \
  -fno-asynchronous-unwind-tables -c hot.c -o "$OUT/hot.o"
# Our toolchain only links wasm.
ld -e crc32 -Ttext-segment=0x100000 "$OUT/hot.o" -o "$OUT/hot.x64"
