#!/bin/sh
# compile.sh <source>: compiles one of the programs here into /out.
set -e
source=$1
output=/out/${source%.*}
compiler=cc
set --

case $source in
*.cpp) compiler=c++ ;;
c-cleanup.c) set -- -fexceptions ;;
# So that its recursion leaves the stack in linear memory alone.
thread-trap.c) set -- -O2 ;;
syscall-64bit-args.c)
  # It grows past 2 GiB, for pointers with the sign bit set.
  set -- -Wl,--max-memory=3221225472
  ;;
esac
exec "$compiler" -Wl,--fatal-warnings "$@" -o "$output" "$source"
