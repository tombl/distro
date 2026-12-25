# Zig for wasm32-linux: upstream's own compiler binary with a patched standard
# library, which Zig compiles from source into every program. LLVM's wasm
# backend needs no changes. Two things differ from other targets:
#
# - Zig cannot link here. It has no musl for this target, and its linker does
#   not know the platform's flags. Zig makes an object file, or C through
#   `-ofmt=c`, and Clang links it.
# - fork() and mmap() do not exist, so std starts programs with a clone()
#   that calls a function, and gets pages from malloc() or memory.grow.
{
  lib,
  pkgs,
  platform,
  stdenv,
  llvm-toolchain,
  sysroot,
  busybox,
  vm-test,
}:

let
  version = "0.17.1";

  binary =
    {
      x86_64-linux = {
        name = "zig-x86_64-linux";
        hash = "sha256-NYGGPjy8/Q/ODvxoLOfp6T2pZmipd3kdNWom0qfpsXo=";
      };
    }
    .${pkgs.stdenv.hostPlatform.system}
      or (throw "zig-toolchain: no compiler pinned for ${pkgs.stdenv.hostPlatform.system}");

  compiler = pkgs.stdenvNoCC.mkDerivation {
    pname = "zig-binary";
    inherit version;
    src = pkgs.fetchurl {
      url = "https://ziglang.org/download/${version}/${binary.name}-${version}.tar.xz";
      inherit (binary) hash;
    };
    installPhase = "cp -r . $out";
    # A static binary, and a library of source code.
    dontFixup = true;
  };

  # The target's system calls, from the headers C programs use.
  syscalls = pkgs.runCommand "zig-wasm32-syscalls.zig" { } ''
    awk -f ${./syscalls.awk} ${sysroot}/include/bits/syscall.h \
      | ${llvm-toolchain}/bin/clang --target=${platform.targetTriple} --sysroot=${sysroot} -E -P -x c - \
      >$out
  '';

  # Against the source tree, whose lib/ the binary ships too.
  patches = [
    ./patches/0001-std-wasm32-linux-with-musl.patch
    ./patches/0002-std-wasm32-linux-without-libc.patch
  ];

  zigLib = pkgs.applyPatches {
    name = "zig-lib-${version}";
    src = "${compiler}/lib";
    inherit patches;
    patchFlags = [ "-p2" ];
    postPatch = "cp ${syscalls} std/os/linux/wasm32-syscalls.zig";
  };

  source = pkgs.fetchurl {
    url = "https://ziglang.org/download/${version}/zig-${version}.tar.xz";
    hash = "sha256-Hom/BmELdpqMd2dsbI1UsJOg22D0iR8vkQFIKQEvDiQ=";
  };

  # The same library with its tests, which the binary's copy leaves out.
  zigLibWithTests = pkgs.applyPatches {
    name = "zig-lib-with-tests-${version}";
    src = source;
    inherit patches;
    postPatch = "cp ${syscalls} lib/std/os/linux/wasm32-syscalls.zig";
  };

  # Only what every program for this kernel may use: see platform.nix.
  cpu = "generic+atomics+bulk_memory+exception_handling+mutable_globals+sign_ext";

  libcPaths = pkgs.writeText "zig-wasm32-linux-libc" ''
    include_dir=${sysroot}/include
    sys_include_dir=${sysroot}/include
    crt_dir=${sysroot}/lib
    msvc_lib_dir=
    kernel32_lib_dir=
    cc_dir=${sysroot}/lib
    darwin_sdk_dir=
  '';

  # `zig` as upstream ships it, on the patched library.
  zig = pkgs.writeShellScriptBin "zig" ''
    export ZIG_LIB_DIR=${zigLib}
    exec ${compiler}/zig "$@"
  '';

  zigFlags = "-target ${platform.multiarchTriple} -mcpu ${cpu} -fno-single-threaded -lc --libc ${libcPaths} -fstrip";

  # Helpers for types that Clang's builtins library leaves out, such as f80.
  compilerRt = pkgs.runCommand "zig-compiler-rt" { nativeBuildInputs = [ zig ]; } ''
    export ZIG_GLOBAL_CACHE_DIR=$TMPDIR/cache ZIG_LOCAL_CACHE_DIR=$TMPDIR/cache
    mkdir -p $out/lib
    zig build-lib ${zigLib}/compiler_rt.zig ${zigFlags} -OReleaseSmall -j$NIX_BUILD_CORES \
      -femit-bin=$out/lib/libcompiler_rt.a
  '';

  # Only the stdenv's builds get these from the environment.
  linkerFlags = lib.concatMapStringsSep " " (flag: "-Wl,${flag}") platform.linkerFlags;

  # zig-wasm-link OBJECT OUTPUT: a program from Zig's object file.
  zig-wasm-link = pkgs.writeShellScriptBin "zig-wasm-link" ''
    set -euo pipefail
    object=$1 output=$2
    ${stdenv.cc}/bin/${stdenv.cc.targetPrefix}cc ${linkerFlags} "$object" ${compilerRt}/lib/libcompiler_rt.a -o "$output"

    # Zig gives every extern function an import name, so the linker takes one
    # that no library defines for an import, which the kernel would then refuse.
    # So it does with every `extern "name"`, even if a library defines it. Only
    # the kernel's own may stay.
    if missing=$(${pkgs.wabt}/bin/wasm-objdump -x -j Import "$output" | grep ' func\[' | grep -v ' <- linux\.'); then
      echo "zig-wasm-link: undefined functions:$missing" >&2
      rm "$output"
      exit 1
    fi
  '';

  # zig-wasm-exe SOURCE OUTPUT [ZIG FLAGS]: a program that uses musl, without
  # debugging information, which would name files of the build machine.
  zig-wasm-exe = pkgs.writeShellScriptBin "zig-wasm-exe" ''
    set -euo pipefail
    source=$1 output=$2
    shift 2
    ${zig}/bin/zig build-obj "$source" ${zigFlags} -femit-bin="$output.o" "$@"
    ${zig-wasm-link}/bin/zig-wasm-link "$output.o" "$output"
    rm "$output.o"
  '';

  # The standard library's own tests, but for those of what the platform lacks:
  # memory mappings and protection, and alternate signal stacks.
  unitTests =
    pkgs.runCommand "zig-std-unit-tests"
      {
        nativeBuildInputs = [
          zig
          zig-wasm-link
        ];
      }
      ''
        export ZIG_GLOBAL_CACHE_DIR=$TMPDIR/cache ZIG_LOCAL_CACHE_DIR=$TMPDIR/cache
        mkdir -p $out/bin
        build() {
          local name=$1 filters=()
          shift
          for filter; do filters+=(--test-filter "$filter"); done
          zig test-obj --test-no-exec --zig-lib-dir ${zigLibWithTests}/lib ${zigLibWithTests}/lib/std/std.zig ${zigFlags} -j$NIX_BUILD_CORES \
            -femit-bin=$name.o "''${filters[@]}"
          zig-wasm-link $name.o $out/bin/zig-test-$name
        }
        build system Io. Thread. heap. process.Environ process.Args time. Random.
        build library debug. log. mem. sort. hash_map. array_list. fmt. json. unicode. zig. math.
        build files fs. posix.test.test.f posix.test.test.p os.linux.test. http. compress. crypto.
      '';

  smoke =
    pkgs.runCommand "zig-smoke"
      {
        nativeBuildInputs = [
          zig-wasm-exe
          zig
        ];
      }
      ''
        export ZIG_GLOBAL_CACHE_DIR=$TMPDIR/cache ZIG_LOCAL_CACHE_DIR=$TMPDIR/cache
        mkdir -p $out/bin
        zig-wasm-exe ${./tests/main.zig} $out/bin/zig-smoke -OReleaseSafe -j$NIX_BUILD_CORES
        zig-wasm-exe ${./tests/main.zig} $out/bin/zig-smoke-debug -ODebug -j$NIX_BUILD_CORES

        # What the platform doesn't have must fail here, not in a guest.
        for program in ${./tests/unsupported}/*.zig; do
          if zig-wasm-exe $program unsupported -ODebug -j$NIX_BUILD_CORES 2>errors; then
            echo "$program builds"
            exit 1
          fi
          grep -q "$(sed -n 's|^// error: ||p' $program)" errors || { cat errors; exit 1; }
        done

        # Without libc: std's own system calls, startup, threads and allocator.
        zig build-obj ${./tests/main.zig} -target wasm32-linux-none -mcpu ${cpu} \
          -fno-single-threaded -fcompiler-rt -fstrip -femit-bin=no-libc.o -OReleaseSafe -j$NIX_BUILD_CORES
        ${llvm-toolchain}/bin/wasm-ld --import-memory --shared-memory --export-table --table-base=3 \
          --max-memory=268435456 -z stack-size=8388608 no-libc.o -o $out/bin/zig-smoke-no-libc
      '';
in
zig.overrideAttrs (_old: {
  pname = "zig-toolchain";
  inherit version;
  meta = {
    description = "Zig compiler with a standard library for wasm32-linux";
    license = lib.licenses.mit;
    platforms = [ "x86_64-linux" ];
  };
  passthru = {
    inherit
      compiler
      cpu
      libcPaths
      patches
      source
      syscalls
      zigLib
      zig-wasm-exe
      zig-wasm-link
      ;
    # Threads, files, a child process and a TCP server, through std.
    testProgram = ./tests/main.zig;
    tests.std = vm-test.installedTest {
      name = "zig-std";
      cpus = 2;
      init = ./tests/std-test.sh;
      contents = [
        busybox
        smoke
      ];
    };
    tests.units = vm-test.installedTest {
      name = "zig-std-units";
      # One of the tests hangs on two, and Zig does the same on other systems.
      cpus = 4;
      init = ./tests/units-test.sh;
      contents = [
        busybox
        unitTests
      ];
    };
  };
})
