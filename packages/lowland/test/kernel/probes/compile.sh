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
  # It grows past 2 GiB, for pointers with the sign bit set. The linker takes
  # the last maximum it is given, and a configuration's come after any here.
  config=$(cc -print-target-triple).cfg
  printf '%s\n' "@/usr/bin/$config" '$-Wl,--max-memory=3221225472' >"/tmp/$config"
  set -- --no-default-config "--config=/tmp/$config"
  ;;
esac
exec "$compiler" -Wl,--fatal-warnings "$@" -o "$output" "$source"
