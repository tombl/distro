# CUTOVER: goes when the seeds build from recipes.
#
# The complete target sysroot: musl, kernel headers, compiler-rt, and libc++.
{
  pkgs,
  platform,
  libcxx,
  llvm-runtimes,
  musl-loader,
  sysroot-base,
}:

pkgs.runCommand "sysroot" { } ''
  mkdir -p $out/lib $out/include/${platform.multiarchTriple} $out/share

  cp -r ${sysroot-base}/include/* $out/include/
  cp ${sysroot-base}/lib/* $out/lib/

  cp -r ${llvm-runtimes}/include/c++ $out/include/
  cp -r ${llvm-runtimes}/include/${platform.targetTriple}/c++ $out/include/${platform.multiarchTriple}/
  cp -r ${llvm-runtimes}/share/libc++ $out/share/
  cp ${llvm-runtimes}/lib/${platform.targetTriple}/* $out/lib/
  # What -shared and -pie link with. Programs are static without them.
  cp ${musl-loader}/lib/ld-musl-wasm32.so.1 $out/lib/libc.so
  for library in c++ c++abi; do
    cp ${libcxx}/lib/lib$library.so.1 $out/lib/lib$library.so
  done
''
