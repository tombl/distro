{ lib }:

let
  # With LTO, wasm-ld generates the final machine code. It must use the
  # same exception and setjmp lowering as Clang does for ordinary objects.
  backendFlags = [
    # LLVM must lower setjmp/longjmp in every translation unit containing a
    # call site; libc cannot add this transformation at link time.
    "-wasm-enable-sjlj"
    # C++ is compiled with exceptions, as on every Linux target. This selects
    # wasm exception handling, which sjlj already uses, instead of compiling
    # `throw` but discarding every catch. C has no landing pads unless it opts
    # in with -fexceptions. Spelled as the backend option rather than
    # -fwasm-exceptions, which assembler-only invocations report as unused.
    "-wasm-enable-eh"
    # The standardized exnref encoding (try_table/throw_ref), chosen over the
    # legacy one in "Userspace" in docs/architecture.md. LLVM 22 still
    # defaults to legacy; spelled out so a default flip can't change it.
    "-wasm-use-legacy-eh=false"
  ];
in
rec {
  targetTriple = "wasm32-unknown-linux-musl";
  multiarchTriple = "wasm32-linux-musl";
  apkArch = "wasm32";

  # The elaborated nixpkgs platform used as the stdenv's host platform. The
  # kernel is Linux but the executable format is not ELF; getting that right
  # makes nixpkgs skip its ELF machinery (rpaths, patchelf, strip-by-default).
  # elaborate always derives `parsed` from `config`, so the format is
  # corrected after the fact.
  system =
    lib.recursiveUpdate
      (lib.systems.elaborate {
        config = targetTriple;
        # Rust's WALI target already uses vendor "unknown" with a different
        # C ABI. Keep the Clang and Nix platform name independent of Rust.
        rust.rustcTargetSpec = "wasm32-lowland-linux-musl";
        rust.platform = {
          arch = "wasm32";
          vendor = "lowland";
          os = "linux";
          env = "musl";
        };
        isStatic = true;
        hasSharedLibraries = false;
      })
      {
        parsed.kernel.execFormat = lib.systems.parse.execFormats.wasm;
        isElf = false;
      };

  # Clang supplies the ABI features. The code generation flags have no work
  # to do when a build system invokes the driver with only object files.
  # Scope the unused-argument exemption to our flags so -Werror still
  # diagnoses unused arguments from the caller.
  compilerFlags = [
    "--start-no-unused-arguments"
  ]
  ++ lib.concatMap (flag: [
    "-mllvm"
    flag
  ]) backendFlags
  ++ [ "--end-no-unused-arguments" ];

  # Default declared maximum of a process's shared memory, in bytes. WebKit
  # reserves a shared memory's full maximum up front from a fixed per-tab
  # budget (64 GiB, 16 GiB on iOS), so this bounds how many processes can be
  # live at once. The maximum cannot be raised after creation: growth past it
  # fails as ENOMEM. Packages whose programs need more set `maxMemory`
  # (a multiple of 64 KiB) on the derivation. RLIMIT_AS still lowers it at
  # exec.
  defaultMaxMemory = 256 * 1024 * 1024;

  # Clang selects the memory import and table export for executable links.
  # Keep the distro's resource limits and LTO settings here.
  linkerFlags = [
    "--max-memory=${toString defaultMaxMemory}"
    # Clang selects this model for cc1, but wasm-ld's LTO backend defaults
    # to discarding exception handlers even with the lowering flags below.
    "--mllvm=-exception-model=wasm"
    # wasm-ld's default shadow stack is 64 KiB, which terminal setup in
    # ncurses/readline overflows; match the 8 MiB Linux convention.
    "-z"
    "stack-size=8388608"
  ]
  ++ map (flag: "--mllvm=${flag}") backendFlags;

  # Autoconf answers for probes that lie under cross-compilation: AC_FUNC_MMAP
  # hard-codes yes for linux hosts though wasm has no mmap, and musl's static
  # dlopen stub links though dynamic loading can never work, so configures
  # enable code paths that fail at compile time or runtime. A site file states
  # the platform truth once for every port, whether built by the stdenv or the
  # SDK.
  configSite = ./config.site;
}
