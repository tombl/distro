#!/bin/bash
# Compares native, today's lowering and a possible fix, which shape.py makes by
# editing the pass's output. Run fetch.sh first.
cd "$(dirname "$0")"
D=$(cd "${LLVM_DIR:-../../build/llvm}" && pwd) || exit
export EM_CONFIG=$D/emconfig
W=$D/shape; mkdir -p $W
$D/main/emscripten/emcc -O1 -c shim.c -o $W/shim.o || exit
g++ -O1 -w shape.cc -o $W/n && $W/n > $W/native.txt
for v in r22 r23 main; do B=$D/$v/bin; [ $v = main ] && B=$D/r23/bin; X=$W/shim.o; [ $v = main ] && X=
 for leg in true false; do
 $B/clang++ --target=wasm32-unknown-emscripten --sysroot=$D/emcache/sysroot -O0 -Xclang -disable-O0-optnone -fno-discard-value-names -fwasm-exceptions -mllvm -wasm-enable-sjlj -S -emit-llvm shape.cc -o $W/a.ll || exit
 $B/opt -S -wasm-lower-em-ehsjlj -wasm-enable-eh -wasm-enable-sjlj $W/a.ll -o $W/today.ll || exit
 python3 -I shape.py $W/today.ll $W/fixed.ll && $B/opt -passes=verify -disable-output $W/fixed.ll || exit
 for k in today fixed; do for o in 0 2; do
  if [ $v = main ]; then $D/main/bin/clang --target=wasm32-unknown-emscripten -O$o -w -fwasm-exceptions -mllvm -wasm-enable-sjlj -mllvm -wasm-use-legacy-eh=$leg -c $W/$k.ll -o $W/$k.o || exit
  else $B/llc -O$o -filetype=obj -exception-model=wasm -wasm-enable-eh -wasm-enable-sjlj -wasm-use-legacy-eh=$leg -verify-machineinstrs $W/$k.ll -o $W/$k.o || exit; fi
  L=1; [ $leg = false ] && L=0
  $D/main/emscripten/em++ -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=$L $W/$k.o $X -o $W/$k.js || exit
  timeout 10 node --stack-size=200 $W/$k.js 2>/dev/null | head -100 > $W/$k-$v-$leg-O$o.txt
  echo "$v legacy=$leg $k O$o size=$(stat -c%s $W/$k.o) diff-from-native-lines=$(diff $W/native.txt $W/$k-$v-$leg-O$o.txt | grep -c '^[<>]')"
 done; done
done; done
