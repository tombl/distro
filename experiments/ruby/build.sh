#!/bin/sh
# build.sh: cross-compiles Ruby outside the guest into $WORK (default ~/ruby-work).
# Run it from anywhere in this checkout. Makes ruby.opt, without the pass, and ruby.spill, with it.
# shellcheck disable=SC2016
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
export WORK="${WORK:-$HOME/ruby-work}"
mkdir -p "$WORK"
cd "$WORK"

fetch() { # URL SHA256
  [ -f "${1##*/}" ] || {
    curl -fL --retry 3 -o part "$1"
    mv part "${1##*/}"
  }
  echo "$2  ${1##*/}" | sha256sum -c -
}
fetch https://cache.ruby-lang.org/pub/ruby/4.0/ruby-4.0.10.tar.xz 1537f7a6003c436546ecab6b48b6e7725a9af2328f45a8af7f42f41c5df90ab8
fetch https://github.com/WebAssembly/binaryen/releases/download/version_134.a/binaryen-version_134.a-x86_64-linux.tar.gz 1d36402f83ccef82f7d53ed5cc4a1f55b73b4e9e141e469397cdcdc33d46f6dd

rm -rf ruby tests build
mkdir ruby tests build
tar -xf ruby-4.0.10.tar.xz -C ruby --strip-components 1
# The core tests, with stand-ins for the C helpers that this build leaves out.
cp -r ruby/benchmark ruby/bootstraptest ruby/lib ruby/test ruby/tool tests/
mkdir -p tests/stubs/-test-/thread
for f in class regexp file memory_view stack integer iter rb_call_super_kw string; do
  echo 'module Bug; end' >"tests/stubs/-test-/$f.rb"
done
: >tests/stubs/-test-/thread/id.rb
: >tests/stubs/continuation.rb
patch -d ruby -p1 <"$here/ruby-wasm.patch"
[ -d binaryen-version_134.a ] || tar -xf binaryen-version_134.a-x86_64-linux.tar.gz

node "$here/deps.ts" "$WORK/deps"
native=$(nix build --no-link --print-out-paths nixpkgs#ruby_4_0 | tail -1)
ln -sfn "$native/bin/ruby" native-ruby

export native
(cd "$repo" && nix develop .#sdk -c bash -ec '
cd "$WORK/build"
../ruby/configure --prefix=/usr --build=x86_64-linux-gnu --host=wasm32-unknown-linux-musl \
  --disable-shared --disable-install-doc --disable-yjit --disable-zjit --with-baseruby="$native/bin/ruby" \
  --with-static-linked-ext --with-out-ext=continuation,win32,win32ole,psych,fiddle,openssl,dbm,gdbm,readline \
  --with-coroutine=pthread --with-setjmp-type=setjmp \
  rb_cv_binary_elf=wasm rb_cv_stack_grow_dir_wasm32=-1 optflags=-O2 debugflags= \
  cppflags="-DHAVE_WORKING_FORK=1 -DCANNOT_FORK_WITH_PTHREAD=1 -I$WORK/deps/usr/include" \
  LDFLAGS="-L$WORK/deps/usr/lib -Wl,-z,stack-size=8388608 -Wl,--max-memory=1073741824"
make -j"$(nproc)" V=1
make DESTDIR="$WORK/install" install
')

opt=binaryen-version_134.a/bin/wasm-opt
$opt -g -O2 build/ruby -o ruby.opt
$opt -g --spill-pointers -O2 build/ruby -o ruby.spill
chmod +x ruby.opt ruby.spill
ls -l ruby.opt ruby.spill
