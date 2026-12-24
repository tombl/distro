#!/bin/sh
set -eu
clang --version
clang++ -v
ninja --version
cmake --version
mkdir /src
tar xzf /llvm.tgz -C /src
cd /src
cmake -G Ninja -S llvm -B /build \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/opt \
  -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
  -DCMAKE_AR="$(command -v llvm-ar)" -DCMAKE_RANLIB="$(command -v llvm-ranlib)" \
  -DCMAKE_CXX_FLAGS_RELEASE="-O0 -DNDEBUG -ffunction-sections -fdata-sections" \
  -DCMAKE_EXE_LINKER_FLAGS="-fuse-ld=lld -Wl,--gc-sections,--icf=all,--strip-all" \
  '-DLLVM_ENABLE_PROJECTS=clang;lld' -DLLVM_TARGETS_TO_BUILD=WebAssembly \
  -DLLVM_USE_LINKER=lld -DLLVM_PARALLEL_LINK_JOBS=1 \
  -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_BENCHMARKS=OFF \
  -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_INCLUDE_DOCS=OFF \
  -DLLVM_ENABLE_ZLIB=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF \
  -DLLVM_ENABLE_LIBEDIT=OFF -DLLVM_ENABLE_LIBPFM=OFF -DLLVM_ENABLE_PLUGINS=OFF \
  -DCLANG_ENABLE_ARCMT=OFF -DCLANG_ENABLE_STATIC_ANALYZER=OFF \
  -DCLANG_ENABLE_OBJC_REWRITER=OFF -DCLANG_PLUGIN_SUPPORT=OFF \
  -DCLANG_DEFAULT_RTLIB=compiler-rt -DCLANG_DEFAULT_CXX_STDLIB=libc++ -DCLANG_DEFAULT_LINKER=lld
cd /build
ninja -j9 clang lld llvm-ar llvm-tblgen clang-tblgen clang-resource-headers
mkdir -p /out/bin /out/lib/clang/23
cp bin/clang-23 /out/bin/clang
cp bin/lld bin/llvm-ar bin/llvm-tblgen bin/clang-tblgen /out/bin
cp -r lib/clang/23/include /out/lib/clang/23/
cd /out/bin
ln -s clang clang++
ln -s lld wasm-ld
ln -s llvm-ar llvm-ranlib
./clang --version
./clang --target=wasm32-unknown-linux-musl -### -x c++ /dev/null
du -sh /out /out/bin/*
wc -c clang lld llvm-*
