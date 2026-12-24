#!/bin/sh
set -eu
triple=wasm32-unknown-linux-musl
mkdir /src
tar xzf /llvm.tgz -C /src
cd /src
# Temporary for the pinned driver. Remove once these are the target defaults.
flags="-ffile-prefix-map=/src=. -mllvm -wasm-enable-sjlj -mllvm -wasm-enable-eh -mllvm -wasm-use-legacy-eh=false"
export PATH=/opt/bin:$PATH
cmake -G Ninja -S runtimes -B /build -DCMAKE_INSTALL_PREFIX=/install \
  "-DCMAKE_C_FLAGS=$flags" "-DCMAKE_CXX_FLAGS=$flags" \
  "-DCMAKE_BUILD_TYPE=Release" \
  "-DCMAKE_SYSTEM_NAME=Linux" \
  "-DCMAKE_SYSROOT=/sysroot" \
  "-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY" \
  "-DCMAKE_C_COMPILER=/opt/bin/clang" \
  "-DCMAKE_CXX_COMPILER=/opt/bin/clang++" \
  "-DCMAKE_ASM_COMPILER=/opt/bin/clang" \
  "-DCMAKE_AR=/opt/bin/llvm-ar" \
  "-DCMAKE_RANLIB=/opt/bin/llvm-ranlib" \
  "-DCMAKE_C_COMPILER_TARGET=$triple" \
  "-DCMAKE_CXX_COMPILER_TARGET=$triple" \
  "-DCMAKE_ASM_COMPILER_TARGET=$triple" \
  "-DCMAKE_ASM_FLAGS=-mexception-handling" \
  "-DCMAKE_BUILD_WITH_INSTALL_RPATH=OFF" \
  "-DCMAKE_SKIP_BUILD_RPATH=ON" \
  "-DCMAKE_SKIP_INSTALL_RPATH=ON" \
  "-DLLVM_ENABLE_RUNTIMES=compiler-rt;libunwind;libcxx;libcxxabi" \
  "-DLLVM_DEFAULT_TARGET_TRIPLE=$triple" \
  "-DLLVM_BUILTIN_TARGETS=$triple" \
  "-DLLVM_ENABLE_PER_TARGET_RUNTIME_DIR=ON" \
  "-DLLVM_INCLUDE_TESTS=OFF" \
  "-DLLVM_INCLUDE_DOCS=OFF" \
  "-DLLVM_BUILD_TOOLS=OFF" \
  "-DLLVM_USE_LINKER=lld" \
  "-DCOMPILER_RT_BUILD_CTX_PROFILE=OFF" \
  "-DCOMPILER_RT_BUILD_CRT=OFF" \
  "-DCOMPILER_RT_DEFAULT_TARGET_ONLY=ON" \
  "-DCOMPILER_RT_BUILD_LIBFUZZER=OFF" \
  "-DCOMPILER_RT_BUILD_MEMPROF=OFF" \
  "-DCOMPILER_RT_BUILD_ORC=OFF" \
  "-DCOMPILER_RT_BUILD_PROFILE=OFF" \
  "-DCOMPILER_RT_BUILD_SANITIZERS=OFF" \
  "-DCOMPILER_RT_BUILD_XRAY=OFF" \
  "-DLIBCXX_ENABLE_SHARED=OFF" \
  "-DLIBCXX_HAS_MUSL_LIBC=ON" \
  "-DLIBCXX_USE_COMPILER_RT=ON" \
  "-DLIBCXXABI_ENABLE_SHARED=OFF" \
  "-DLIBCXXABI_USE_COMPILER_RT=ON" \
  "-DLIBCXXABI_USE_LLVM_UNWINDER=ON" \
  "-DLIBCXXABI_ENABLE_STATIC_UNWINDER=ON" \
  "-DLIBCXXABI_STATICALLY_LINK_UNWINDER_IN_STATIC_LIBRARY=ON" \
  "-DLIBUNWIND_ENABLE_SHARED=OFF" \
  "-DLIBUNWIND_HIDE_SYMBOLS=ON" \
  "-DLIBUNWIND_USE_COMPILER_RT=ON"
ninja -j9 -C /build install
mkdir -p /out/include/wasm32-linux-musl /out/lib /out/lib/clang/23/lib/$triple
cp -r /install/include/c++ /out/include/
cp -r /install/include/$triple/c++ /out/include/wasm32-linux-musl/
cp /install/lib/$triple/*.a /out/lib/
cp /out/lib/libclang_rt.builtins.a /out/lib/clang/23/lib/$triple/
ls -lh /out/lib/
du -sh /out
