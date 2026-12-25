#!/bin/bash
# REPO=~/distro host/setup.sh BRANCH: a native build of the guest's Zig compiler (Debug, without LLVM), for trying
# compiler changes in seconds. Its source goes to host/work/src: edit it there, run host/build.sh, then host/zigw.
set -e; cd "$(dirname "$0")"; f="git+file://${REPO:?}?ref=refs/heads/${1:?branch}"
get() { nix build --no-link --print-out-paths "$f#$1"; }
[ ! -e work ] || { echo "host/work exists: remove it first" >&2; exit 1; }
source=$(get zig.src) toolchain=$(get legacyPackages.x86_64-linux.llvm-toolchain-unwrapped)
stock=$(get zig-toolchain.compiler) libc=$(get zig-toolchain.libcPaths)
sysroot=$(sed -n 's|^include_dir=\(.*\)/include$|\1|p' "$libc")
mkdir -p work/bin work/lib; cd work
cp -r "$source" src; chmod -R u+w src; ln -s "$stock" stock; cp "$libc" libc.txt
git -C src init -q; git -C src add -A; git -C src -c user.name=x -c user.email=x@x commit -qm base
for tool in cc:clang c++:clang++; do
  printf '#!/bin/sh\nexec %s/bin/%s --target=wasm32-unknown-linux-musl --sysroot=%s "$@"\n' "$toolchain" ${tool#*:} "$sysroot" >bin/${tool%%:*}
done
printf '#!/bin/sh\nexec %s/bin/llvm-ar "$@"\n' "$toolchain" >bin/ar
ln -s "$toolchain/bin/wasm-ld" bin/wasm-ld; chmod +x bin/cc bin/c++ bin/ar
# As the package lays out its library.
for entry in src/lib/*; do case ${entry##*/} in include|libc|libcxx|libcxxabi|libtsan|libunwind) ;; *) ln -s "../$entry" lib/ ;; esac; done
mkdir lib/libcxx lib/libcxxabi lib/prebuilt
ln -s "$(echo "$toolchain"/lib/clang/*/include)" lib/include
ln -s "$sysroot/include/wasm32-linux-musl/c++/v1" lib/libcxx/include; ln -s "$sysroot/include/c++/v1" lib/libcxxabi/include
for library in compiler_rt ubsan_rt; do
  stock/zig build-lib --zig-lib-dir "$PWD/src/lib" -target wasm32-linux-musl -mcpu "$(cat ../cpu)" -lc --libc libc.txt \
    -fno-single-threaded -fstrip -OReleaseSmall -femit-bin=lib/prebuilt/lib$library.a src/lib/$library.zig
done
../build.sh
