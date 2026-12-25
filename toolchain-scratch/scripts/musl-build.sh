#!/usr/bin/env bash
# musl-build.sh <musl checkout> <out dir>: builds libc like distro's recipe does.
set -e
export PATH=/nix/store/8zv0xrgaknkzbsg704zka6dxx0b5dv4n-llvm-toolchain-unwrapped-23.1.8/bin:$PATH
rm -rf "$2"; mkdir -p "$2/src"; cp -r "$1"/. "$2/src"; cd "$2/src"; rm -rf obj lib .git
printf 'ARCH=wasm32\nprefix=%s/sysroot\nsyslibdir=%s/sysroot\nCFLAGS=\n' "$2" "$2" > config.mak
make -j"$(nproc)" >"$2/build.log" 2>&1 || { tail -30 "$2/build.log"; exit 1; }
make install-libs install-headers >>"$2/build.log" 2>&1
grep -nE 'warning|error' "$2/build.log" | grep -iE 'malloc|glue|map\.c' | head -20
ls -l lib/libc.a obj/no-mmap 2>&1; cat obj/no-mmap.log 2>/dev/null | head
