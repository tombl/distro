#!/bin/sh
set -eu
mkdir /src
tar xzf /llvm.tgz -C /src
cd /src
/patch -p1 < /port.patch
export PATH=/opt/bin:$PATH
triple=wasm32-unknown-linux-musl
# Pinned before the driver defaults. Keep the target fixes in the fork.
flags="-mllvm -wasm-enable-sjlj -mllvm -wasm-enable-eh -mllvm -wasm-use-legacy-eh=false"
link="-Wl,--max-memory=4294967296,-z,stack-size=8388608"
clang --target=$triple --sysroot=/sysroot -O2 -c /atexit.c -o /atexit.o
cmake -G Ninja -S llvm -B /build \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSROOT=/sysroot \
  -DCMAKE_SYSTEM_PROCESSOR=wasm32 -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY \
  -DCMAKE_C_COMPILER=/opt/bin/clang -DCMAKE_CXX_COMPILER=/opt/bin/clang++ \
  -DCMAKE_C_COMPILER_TARGET=$triple -DCMAKE_CXX_COMPILER_TARGET=$triple \
  -DCMAKE_ASM_COMPILER=/opt/bin/clang -DCMAKE_ASM_COMPILER_TARGET=$triple \
  -DCMAKE_AR=/opt/bin/llvm-ar -DCMAKE_RANLIB=/opt/bin/llvm-ranlib \
  -DCMAKE_C_FLAGS="$flags" -DCMAKE_CXX_FLAGS="$flags" \
  -DCMAKE_CXX_FLAGS_RELEASE="-O0 -DNDEBUG" \
  -DCMAKE_EXE_LINKER_FLAGS="$link /atexit.o" \
  '-DLLVM_ENABLE_PROJECTS=clang;lld' -DLLVM_TARGETS_TO_BUILD=WebAssembly \
  -DLLVM_HOST_TRIPLE=$triple -DLLVM_DEFAULT_TARGET_TRIPLE=$triple \
  -DLLVM_NATIVE_TOOL_DIR=/opt/bin -DLLVM_TABLEGEN=/opt/bin/llvm-tblgen \
  -DCLANG_TABLEGEN=/opt/bin/clang-tblgen \
  -DLLVM_ENABLE_THREADS=ON -DLLVM_ENABLE_PIC=OFF -DLLVM_BUILD_STATIC=ON \
  -DBUILD_SHARED_LIBS=OFF -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON -DCMAKE_SKIP_RPATH=ON \
  -DLLVM_ENABLE_ZLIB=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF \
  -DLLVM_ENABLE_LIBEDIT=OFF -DLLVM_ENABLE_LIBPFM=OFF -DLLVM_ENABLE_FFI=OFF \
  -DLLVM_ENABLE_CURL=OFF -DLLVM_ENABLE_HTTPLIB=OFF -DLLVM_ENABLE_BACKTRACES=OFF \
  -DLLVM_ENABLE_PLUGINS=OFF -DLLVM_ENABLE_UNWIND_TABLES=OFF -DLLVM_ENABLE_CRASH_OVERRIDES=OFF \
  -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_BENCHMARKS=OFF -DLLVM_INCLUDE_EXAMPLES=OFF \
  -DLLVM_INCLUDE_DOCS=OFF -DLLVM_INCLUDE_UTILS=OFF -DLLVM_BUILD_UTILS=OFF \
  -DCLANG_ENABLE_ARCMT=OFF -DCLANG_ENABLE_STATIC_ANALYZER=OFF -DCLANG_ENABLE_OBJC_REWRITER=OFF \
  -DCLANG_INCLUDE_TESTS=OFF -DCLANG_PLUGIN_SUPPORT=OFF -DCLANG_DEFAULT_RTLIB=compiler-rt \
  -DCLANG_DEFAULT_CXX_STDLIB=libc++ -DCLANG_DEFAULT_LINKER=lld
cd /build
if [ "${1:-}" = parts ]; then
  types=tools/clang/lib/Driver/CMakeFiles/obj.clangDriver.dir/Types.cpp.o
  ninja -j2 LLVMDemangle "$types"
  mkdir /out
  cp lib/libLLVMDemangle.a "$types" /out/
  cp -r include/llvm/Config /out/
  exit
fi
ninja -j8 clang lld llvm-ar
mkdir -p /out/bin
cp bin/clang-23 /out/bin/clang
cp bin/lld bin/llvm-ar /out/bin
cd /out/bin
ln -s clang clang++
ln -s lld wasm-ld
ln -s llvm-ar llvm-ranlib
wc -c clang lld llvm-ar
