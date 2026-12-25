# Specializes interpreters for the programs they run. It runs on the build
# platform, on the memory of a process on Linux on WebAssembly, and the process
# loads what comes back with tmap().
#
# Only the patches are ours, so that a new release is a change of the pins here.
# waffle is the compiler that weval is made of.
{
  pkgs,
  weval-src ? pkgs.fetchFromGitHub {
    owner = "bytecodealliance";
    repo = "weval";
    rev = "81bcab9f00d39ebadcf1733afc147d750dcb45c1"; # 0.5.2
    hash = "sha256-ZyIVdpkipdrWAdq0AdGcfUmvm2LGRngRhCrCj8HEgFM=";
  },
  waffle-src ? pkgs.fetchFromGitHub {
    owner = "bytecodealliance";
    repo = "waffle";
    rev = "dad4f9cb1e05014c8e49648bc45e071aad54dca3"; # 0.4.0
    hash = "sha256-rNXE6p/US1sY5O6pbGRapoQJuQk1h6xfoaVbUCP2Oak=";
  },
}:

let
  patched =
    name: src: patches:
    pkgs.applyPatches { inherit name src patches; };
  waffle = patched "waffle" waffle-src [
    ./waffle/0001-Support-shared-memories.patch
    ./waffle/0002-Add-the-threads-proposal-s-operators-memory.init-and.patch
    ./waffle/0003-Support-exceptions-tags-try_table-throw-and-throw_re.patch
    ./waffle/0004-Leave-out-empty-sections.patch
    ./waffle/0005-merge_blocks-keep-the-edge-positions-right.patch
    ./waffle/0006-CFGInfo-only-resolve-aliases.patch
  ];
  weval = patched "weval" weval-src [
    ./weval/0001-Take-memory-from-a-live-process-instead-of-Wizer.patch
    ./weval/0002-Move-to-waffle-0.4.patch
    ./weval/0003-Specialize-functions-for-a-running-process.patch
    ./weval/0004-Build-the-release-with-link-time-optimization.patch
    ./weval/0005-Keep-the-module-loaded-between-specializations.patch
    ./weval/0006-Evaluate-blocks-in-the-order-of-the-program.patch
    ./weval/0007-Pass-registers-on-to-blocks-with-one-predecessor.patch
  ];
in

pkgs.rustPlatform.buildRustPackage (finalAttrs: {
  pname = "weval";
  version = "0.5.2";

  # weval looks for waffle next to it.
  src = pkgs.runCommand "weval-src" { } ''
    mkdir $out
    cp -r ${waffle} $out/waffle
    cp -r ${weval} $out/weval
  '';
  sourceRoot = "weval-src/weval";
  cargoHash = "sha256-O4Qe2tyI3M1uUyyTgB4y8lhMxOFXiNTukuuR7ACaDRI=";

  postInstall = ''
    install -D -m 644 -t $out/include include/weval.h include/weval-chunk.h
  '';

  passthru = { inherit waffle; };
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
        clang --target=wasm32 -O2 -nostdlib -ffreestanding -matomics -mbulk-memory \
          -isystem ${libc} -isystem ${finalAttrs.finalPackage}/include \
          -Wl,--no-entry,--import-table,--allow-undefined \
          -Wl,--import-memory,--shared-memory,--initial-memory=262144,--max-memory=1048576 \
          ${./tests/chunk.c} -o chunk.linked.wasm
        node ${./tests/chunk.mjs} weval chunk.linked.wasm
        touch $out
      '';

  meta = {
    description = "Partial evaluator that turns interpreters into compilers";
    homepage = "https://github.com/bytecodealliance/weval";
    license = with pkgs.lib.licenses; [
      asl20
      llvm-exception
    ];
    mainProgram = "weval";
  };
})
