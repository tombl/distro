#!/usr/bin/env bash
# Builds a napi-rs crate as a shared library for our target. usage: rust-build.sh SRC OUT
set -euo pipefail
B=/work; R=$B/roots; src=$1; out=$2
if [ ! -e $B/rust/std ]; then
  mkdir -p $B/rust/std.tmp; cp -r $R/rustsrc/. $B/rust/std.tmp; chmod -R u+w $B/rust/std.tmp
  for p in $B/src/std-patches/*.patch; do patch -s -p1 -d $B/rust/std.tmp <$p; done
  sed -i "s|^\[patch.crates-io\]$|[patch.crates-io]\nlibc = { path = \"$(readlink -f $R/libcsrc)\" }|" $B/rust/std.tmp/library/Cargo.toml
  install -m644 $B/src/std-patches/Cargo.lock $B/rust/std.tmp/library/Cargo.lock
  mv $B/rust/std.tmp $B/rust/std
fi
mkdir -p $B/rust/lib $B/rust/bin $B/rust/cargo-home
[ -e $B/rust/lib/libunwind.a ] || { $R/sdk/bin/clang -O2 -fPIC -c $B/src/std-patches/unwind-stubs.c -o $B/rust/lib/u.o; /work/roots/sdk/bin/wasm32-unknown-linux-musl-ar rcs $B/rust/lib/libunwind.a $B/rust/lib/u.o; }
export CARGO_HOME=$B/rust/cargo-home __CARGO_TESTS_ONLY_SRC_ROOT=$B/rust/std/library RUSTC=${RUSTC:-$R/rustc/bin/rustc} CARGO_BUILD_JOBS=6
export CARGO_TARGET_WASM32_UNKNOWN_LINUX_MUSL_LINKER=$R/sdk/bin/wasm32-unknown-linux-musl-clang
export CARGO_TARGET_WASM32_UNKNOWN_LINUX_MUSL_RUSTFLAGS="-L $B/rust/lib ${EXTRA_RUSTFLAGS-}"
cd $src
$R/cargo/bin/cargo rustc --crate-type cdylib --release -p ${PKG:-lightningcss_node} --target $B/rust/wasm32-unknown-linux-musl.json -Zjson-target-spec -Zbuild-std=std,panic_abort -Zbuild-std-features= --config 'profile.release.panic="abort"' --config "profile.release.lto=\"${LTO:-off}\"" ${CARGO_ARGS-} --target-dir $out
