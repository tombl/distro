#!/bin/sh
# rb.sh LOG SRC TARGETDIR: the Rust build, within limits
B=/work; exec systemd-run --user --collect -q --wait -p Nice=10 -p MemoryMax=8G -p MemorySwapMax=0 -p StandardOutput=truncate:$B/out/$1 -p StandardError=append:$B/out/$1 -E PATH="$PATH" -E HOME=$HOME -E LTO="$LTO" -E PKG="$PKG" -E CARGO_ARGS="$CARGO_ARGS" -E EXTRA_RUSTFLAGS="$EXTRA_RUSTFLAGS" taskset -c ${CPU:-12-17} $B/scripts/rust-build.sh $2 $3
