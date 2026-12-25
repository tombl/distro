W=/var/tmp/2026-12-22-fork; CC=/nix/store/a4bwrfs8yq5kv3894bwkzbpcyr075s1z-wasm32-unknown-linux-musl-llvm-toolchain-wrapper-22.1.8/bin/wasm32-unknown-linux-musl-cc; CXX=/nix/store/a4bwrfs8yq5kv3894bwkzbpcyr075s1z-wasm32-unknown-linux-musl-llvm-toolchain-wrapper-22.1.8/bin/wasm32-unknown-linux-musl-c++; FORKIFY=/var/tmp/2026-12-22-fork/target/release/forkify
AR=/nix/store/00izwc717bxxyk0b6jhjfvzq1gm8sq4k-llvm-toolchain-22.1.8/bin/llvm-ar
SJ="-mllvm -wasm-enable-sjlj -mllvm -wasm-enable-eh -mllvm -wasm-use-legacy-eh=false"
LF="$SJ -Wl,--max-memory=268435456 -Wl,-z,stack-size=8388608 -Wl,--mllvm=-exception-model=wasm -Wl,--mllvm=-wasm-enable-sjlj -Wl,--mllvm=-wasm-enable-eh -Wl,--mllvm=-wasm-use-legacy-eh=false"
