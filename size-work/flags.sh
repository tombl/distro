#!/usr/bin/env bash
# flags.sh branch... : show the -O flags each kind of file gets, and the size of its object
for b in "$@"; do
  s=/tmp/flags/${b//\//-}; rm -rf $s; mkdir -p $s; git -C /home/user/workspace/repo/.amp/in/wt-linux archive $b | tar x -C $s; cd $s
  m() { make -j2 ARCH=${A:-wasm} LLVM=1 HOSTCC=$HC "$@"; }
  m defconfig >/dev/null 2>&1; m V=1 lib/lz4/lz4_decompress.o lib/string.o fs/open.o >log 2>&1 || tail -5 log
  for f in lib/lz4/lz4_decompress lib/string fs/open; do echo "$b $f: $(grep -aoE -- ' -O[0-9sz]' $(dirname $f)/.$(basename $f).o.cmd | tr -d '\n')  $(stat -c %s $f.o) bytes"; done
done
