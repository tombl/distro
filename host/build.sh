#!/bin/bash
# host/build.sh: rebuild host/work/zig from host/work/src, in about 30 seconds
cd "$(dirname "$0")/work/src" || exit
exec ../stock/zig build-exe --zig-lib-dir "$PWD/lib" -ODebug -fno-llvm -fno-lld -lc -femit-bin=../zig --name zig \
  --dep build_options -Mroot=src/main.zig -Mbuild_options=../../options.zig
