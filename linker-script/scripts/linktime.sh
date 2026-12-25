#!/usr/bin/env bash
# Times the steps from vmlinux.a to vmlinux.wasm. Run under `nix develop .#linux` on a quiet machine.
PATH=$PATH:/nix/store/f1qp95r8la2y54ldh5v53a7ch8xblqh6-wabt-1.0.41/bin
export KBUILD_BUILD_USER=nixbld KBUILD_BUILD_HOST=localhost KBUILD_BUILD_VERSION=1 KBUILD_BUILD_TIMESTAMP=2026-12-25
CC22=$(ls -d /nix/store/*-clang-wrapper-22*/bin/clang | head -1); LD=/home/user/lld-bins/new/wasm-ld
mk(){ make -s -C /home/user/wt/$1 O=/home/user/out/$2 -j8 HOSTCC=$CC22 LD=$LD vmlinux.wasm >/dev/null 2>&1 || echo FAIL $2; }
t(){ local s=$(date +%s%N); "$@"; echo $(( ($(date +%s%N)-s)/1000000 )); }
st(){ sort -n | awk '{a[NR]=$1}END{print "median "a[int((NR+1)/2)]" ms, range "a[1]"-"a[NR]", n="NR}'; }
for v in "base base" "merge merge" "lds lds2"; do set -- $v; o=/home/user/out/$2; mk $1 $2
 for i in $(seq 9); do t mk $1 $2; done | st | sed "s/^/$2 make, nothing to do: /"
 for i in $(seq 9); do rm -f $o/vmlinux.o $o/vmlinux.unstripped $o/arch/wasm/vmlinux.wat $o/arch/wasm/sections.json $o/vmlinux.wasm; t mk $1 $2; done | st | sed "s/^/$2 make, from vmlinux.a: /"; done
cd /home/user/out/lds2
r(){ $LD -z noexecstack -r -o /tmp/lt.o --whole-archive vmlinux.a --no-whole-archive; }
f(){ $LD -z noexecstack --import-memory --max-memory=4294967296 --shared-memory --export-table --build-id=sha1 --script=arch/wasm/kernel/vmlinux.lds -o /tmp/lt.wasm --whole-archive vmlinux.a .vmlinux.export.o init/version-timestamp.o --no-whole-archive; }
for i in $(seq 15); do t r; done | st | sed 's/^/wasm-ld -r alone: /'; for i in $(seq 15); do t f; done | st | sed 's/^/final wasm-ld alone: /'
