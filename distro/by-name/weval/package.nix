# Specializes interpreters for the programs they run. It runs on the build
# platform, on the memory of a process on Linux on WebAssembly, and only outputs
# the new functions. README.md says how to use it.
{
  lib,
  pkgs,
  waffle,
}:

let
  source = pkgs.applyPatches {
    name = "weval-source";
    src = pkgs.fetchFromGitHub {
      owner = "bytecodealliance";
      repo = "weval";
      rev = "81bcab9f00d39ebadcf1733afc147d750dcb45c1"; # 0.5.2
      hash = "sha256-ZyIVdpkipdrWAdq0AdGcfUmvm2LGRngRhCrCj8HEgFM=";
    };
    patches = lib.filesystem.listFilesRecursive ./patches;
  };
in

pkgs.rustPlatform.buildRustPackage (finalAttrs: {
  pname = "weval";
  version = "0.5.2";

  # weval looks for waffle next to it.
  src = pkgs.runCommand "weval-src" { } ''
    mkdir $out
    cp -r ${waffle.src} $out/waffle
    cp -r ${source} $out/weval
  '';
  sourceRoot = "weval-src/weval";
  cargoHash = "sha256-O4Qe2tyI3M1uUyyTgB4y8lhMxOFXiNTukuuR7ACaDRI=";

  postInstall = ''
    install -D -m 644 -t $out/include include/weval.h ${./include}/weval-chunk.h
  '';

  # An interpreter has itself specialized while it runs, in Node.
  passthru.tests.chunk =
    let
      # weval.h wants these of a libc.
      libc = pkgs.linkFarm "weval-test-libc" {
        "stdlib.h" = pkgs.writeText "stdlib.h" ''
          #define NULL ((void *)0)
          void *malloc(__SIZE_TYPE__);
          void *realloc(void *, __SIZE_TYPE__);
          void free(void *);
        '';
        "string.h" = pkgs.writeText "string.h" ''
          #include <stdbool.h>
          #define memcpy __builtin_memcpy
          #define memset __builtin_memset
        '';
      };
    in
    pkgs.runCommand "weval-chunk-test"
      {
        nativeBuildInputs = [
          finalAttrs.finalPackage
          pkgs.llvmPackages.clang-unwrapped
          pkgs.llvmPackages.lld
          pkgs.nodejs_26
        ];
      }
      ''
        link() {
          clang --target=wasm32 -O2 -nostdlib -ffreestanding -matomics -mbulk-memory \
            -isystem ${libc} -isystem ${finalAttrs.finalPackage}/include \
            -Wl,--no-entry,--import-table,--allow-undefined \
            -Wl,--import-memory,--shared-memory,--initial-memory=262144,--max-memory=1048576 \
            -Wl,--export=request,--export=run,--export=traced \
            "$@" ${./tests/chunk.c}
        }
        link -o chunk.linked.wasm
        node ${./tests/chunk.mjs} weval chunk.linked.wasm
        # A linker may leave out what weval.h exports, and only keep the names.
        link '-Dexport_name(name)=used' -o unexported.linked.wasm
        node ${./tests/chunk.mjs} weval unexported.linked.wasm
        touch $out
      '';

  meta = {
    description = "Partial evaluator that turns interpreters into compilers";
    homepage = "https://github.com/bytecodealliance/weval";
    license = with lib.licenses; [
      asl20
      llvm-exception
    ];
    mainProgram = "weval";
    # For the build machine, so it stays out of the APK repository.
    badPlatforms = [ lib.systems.inspect.patterns.isWasm ];
  };
})
