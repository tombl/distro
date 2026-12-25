#!/bin/bash
# Compiles each program with each compiler and runs it in Node. Headers, runtime
# and linker are always Emscripten's, so only the compiler changes. Run fetch.sh
# first. SRCS and OPTS narrow the run: SRCS=small OPTS=2 ./matrix.sh
cd "$(dirname "$0")"
D=$(cd "${LLVM_DIR:-../../build/llvm}" && pwd) || exit
export EM_CONFIG=$D/emconfig
O=$D/matrix; mkdir -p $O; EM=$D/main/emscripten/em++
# This repository's clang, without the SDK's wrapper and its flags.
FORK=${FORK:-$(nix develop ../..#sdk -c clang++ --version 2>/dev/null | sed -n 's/^InstalledDir: //p')/clang++}
run(){ timeout 20 node "$1" 2>&1 | grep -v '^$' | sed 's/0x[0-9a-f]*/PTR/g; s/ at .*//' | head -${2:-9} | tr '\n' '|'; echo; }
for src in ${SRCS:-small noexcept setjmp}; do
 echo "#### $src"
 for c in r22 r23 main fork; do
  case $c in fork) CC=$FORK;; *) CC=$D/$c/bin/clang++;; esac
  for o in ${OPTS:-0 1 2}; do for leg in true false; do
   b=$O/$src-$c-O$o-$leg
   $CC --target=wasm32-unknown-emscripten --sysroot=$D/emcache/sysroot -std=c++23 -O$o \
     -fwasm-exceptions -mllvm -wasm-enable-sjlj -mllvm -wasm-use-legacy-eh=$leg \
     -c $src.cc -o $b.o 2>$b.err || { echo "$c O$o legacy=$leg: compile failed: $(grep -m1 -E 'error|Assert' $b.err)"; continue; }
   L=1; [ $leg = false ] && L=0
   $EM -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=$L $b.o -o $b.js 2>$b.err || { echo "$c O$o legacy=$leg: link failed: $(grep -m1 error $b.err)"; continue; }
   printf '%-5s O%s legacy=%-5s ' $c $o $leg; run $b.js
  done; done
 done
 for o in 0 2; do $EM -std=c++23 -O$o -fexceptions $src.cc -o $O/$src-js.js 2>$O/e || cat $O/e; printf 'main  O%s JS-EH        ' $o; run $O/$src-js.js; done
 for o in 0 2; do g++ -std=c++23 -O$o $src.cc -o $O/n; printf 'gcc native O%s        ' $o; $O/n 2>&1 | sed 's/0x[0-9a-f]*/PTR/g' | tr '\n' '|'; echo; done
done
