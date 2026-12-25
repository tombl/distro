#!/bin/bash
# check.sh BUILD_BIN: how wasm-ld replaces its output when it can't map a file.
b=$1; here=$(cd "$(dirname "$0")" && pwd); w=$(mktemp -d); full=$w/full; mkdir $full
trap 'kill $(jobs -p) 2>/dev/null; sudo umount $full; rm -rf $w' EXIT
gcc -shared -fPIC -o $w/nommap.so $here/nommap.c -ldl
printf '.globl f\nf:\n .functype f () -> (i32)\n i32.const 1\n end_function\n.section .data.d,"",@\n.globl d\nd:\n .int8 1\n .skip 262143,7\n .size d, 262144\n' >$w/f.s
$b/llvm-mc -filetype=obj -triple=wasm32 $w/f.s -o $w/f.o || exit 1
link() { env $1 $b/wasm-ld --no-entry --export-all --no-gc-sections -o "$2" $w/f.o; }
NO=LD_PRELOAD=$w/nommap.so
cd $w; mkdir ref run new
(cd ref && link A=1 out); (cd new && link $NO out); cmp ref/out new/out && echo "new file: same bytes, mode $(stat -c %a new/out)"
cp "$(command -v sleep)" run/out; run/out 60 & sleep 0.5
(cd run && link $NO out); echo "running program: exit $?"; cmp ref/out run/out && echo "running program: replaced"
link $NO /dev/null; echo "/dev/null: exit $?, $(stat -c %F /dev/null)"
link $NO - | cmp - ref/out >/dev/null; echo "stdout: exit ${PIPESTATUS[0]}, $(link $NO - | wc -c) bytes against $(stat -c %s ref/out)"
sudo mount -t tmpfs -o size=128k,mode=777 tmpfs $full
echo old >$full/out; link $NO $full/out; echo "disk full: exit $?, output now: $(head -c 20 $full/out | tr -d '\0' | cat -v), $(stat -c %s $full/out) bytes"
echo "left behind: $(find $w -name '*.tmp*' | wc -l)"
