# Cross-compiles libffi, zlib and pcre2 into /tmp/sys, for quick iteration only.
set -e
export PATH=$HOME/.local/bin:/tmp/sdk/bin:$PATH H=wasm32-unknown-linux-musl CFLAGS="-O2"
export CC=$H-cc AR=$H-ar RANLIB=$H-ranlib
mkdir -p /tmp/sys /tmp/x; cd /tmp/src/ffi
cp ~/workspace/glib/packages/lowland/src/pkgs/libffi/static.c src/wasm/
awk -f ~/workspace/glib/packages/lowland/src/pkgs/libffi/calls.awk > src/wasm/calls.h
rm -rf wasm32-unknown-linux-musl
./configure --host=$H --prefix=/tmp/sys --disable-shared --disable-docs --disable-multi-os-directory CFLAGS="-Os -mgc"
make -j3 install
[ -d /tmp/x/zlib-1.3.1 ] || tar xf /tmp/dl/zlib-1.3.1.tar.gz -C /tmp/x
[ -d /tmp/x/pcre2-10.50 ] || tar xf /tmp/dl/pcre2-10.50.tar.bz2 -C /tmp/x
[ -n "$FFI_ONLY" ] && exit; cd /tmp/x/zlib-1.3.1; ./configure --prefix=/tmp/sys --static; make -j3 install
cd /tmp/x/pcre2-10.50; ./configure --host=$H --prefix=/tmp/sys --disable-shared --disable-pcre2grep-callout-fork; make -j3 install
