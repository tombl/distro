# The LLVM libraries rustc links, for the guest: clang's build of the same
# source, with the libraries instead of the tools. rustc's build script asks
# llvm-config what to link and with which flags. A cross-compiled one can't
# run, so bin/llvm-config answers from the build machine's.
{
  clang,
  llvm-toolchain-unwrapped,
  pkgs,
}:

let
  native = llvm-toolchain-unwrapped;

  # REQUIRED_COMPONENTS in compiler/rustc_llvm/build.rs, and the backend.
  components = [
    "ipo"
    "bitreader"
    "bitwriter"
    "linker"
    "asmparser"
    "lto"
    "coverage"
    "instrumentation"
    "webassembly"
  ];

  # The build machine's LLVM also has its own backend.
  llvmConfig = pkgs.writeText "llvm-config" ''
    #!${pkgs.runtimeShell}
    ${native}/bin/llvm-config "$@" | tr ' ' '\n' \
      | grep -vE '^(-lLLVM)?(X86|AArch64|x86|aarch64)' \
      | sed 's|${native}|@out@|g' | tr '\n' ' '
  '';
in
clang.overrideAttrs (old: {
  pname = "llvm-for-rustc";

  cmakeFlags = builtins.filter (flag: flag != "-DLLVM_ENABLE_PROJECTS=clang;lld") old.cmakeFlags ++ [
    "-DLLVM_ENABLE_PROJECTS="
  ];

  # Only what rustc links: LLVM's JIT, for one, doesn't build for wasm.
  ninjaFlags = [ "llvm-headers" ];
  preBuild = ''
    install -Dm755 ${llvmConfig} $out/bin/llvm-config
    substituteInPlace $out/bin/llvm-config --subst-var out
    for flag in $($out/bin/llvm-config --link-static --libs ${toString components}); do
      ninjaFlagsArray+=("''${flag#-l}")
    done
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib $out/include
    cp lib/*.a $out/lib/
    # LLVM needs it wherever clang does.
    cp $NIX_BUILD_TOP/cxa-thread-atexit.o $out/lib/
    cp -r ../llvm/include/llvm ../llvm/include/llvm-c $out/include/
    chmod -R u+w $out/include
    cp -r include/llvm $out/include/
    # What CMake and Ninja leave there names the build directory.
    find $out/include \( -name '*.cmake' -o -name '*.d' \) -delete
    find $out/include -depth -type d -name CMakeFiles -exec rm -r {} +
    runHook postInstall
  '';

  passthru = { };
  meta.hydraPlatforms = [ ];
})
