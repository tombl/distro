{
  pkgs,
  lib,
  platform,
  llvm-toolchain,
  sysroot,
}:

let
  target = platform.multiarchTriple;

  unwrapped = pkgs.zig_0_16.overrideAttrs (old: {
    patches = (old.patches or [ ]) ++ [
      (pkgs.replaceVars ./compiler-patches/0001-add-distro-wasm-linux-target.patch {
        inherit (platform) targetTriple;
      })
      (pkgs.replaceVars ./compiler-patches/0002-link-external-libc-for-wasm.patch {
        defaultMaxMemory = toString platform.defaultMaxMemory;
        ltoFlags = lib.concatMapStringsSep ", " builtins.toJSON (
          builtins.filter (lib.hasPrefix "--mllvm=") platform.linkerFlags
        );
      })
    ];
  });

  clangConfig = pkgs.writeText "zig-clang.cfg" ''
    --sysroot=${sysroot}
    ${toString platform.compilerFlags}
    -ffile-prefix-map=${sysroot}=/usr
  '';

  libcFile = pkgs.writeText "wasm32-linux-musl.libc" ''
    include_dir=${sysroot}/include
    sys_include_dir=${sysroot}/include
    crt_dir=${sysroot}/lib
    msvc_lib_dir=
    kernel32_lib_dir=
    gcc_dir=
  '';

  zigLib = pkgs.runCommand "zig-lib-wasm32-linux-${unwrapped.version}" { } ''
    cp -r ${unwrapped}/lib/zig $out
    chmod -R u+w $out

    patch --fuzz=0 -p1 -d $out < ${./patches/0001-std-add-wasm32-linux-basics.patch}
    patch --fuzz=0 -p1 -d $out < ${./patches/0002-build-apply-distro-target-defaults.patch}
    patch --fuzz=0 -p1 -d $out < ${./patches/0003-io-use-linux-futexes-and-buffered-maps.patch}
    patch --fuzz=0 -p1 -d $out < ${./patches/0004-spawn-with-callback-clone.patch}
    patch --fuzz=0 -p1 -d $out < ${./patches/0005-threads-and-wasm-signal-handling.patch}
    patch --fuzz=0 -p1 -d $out < ${./patches/0006-wasm-process-startup.patch}
    patch --fuzz=0 -p1 -d $out < ${./patches/0007-build-run-linux-wasm-tests.patch}
    install -m644 ${./wasm32.zig} $out/std/os/linux/wasm32.zig
    # Expand the header's aliases and architecture-specific calls with the
    # same preprocessor used for C applications.
    awk -f ${./syscalls.awk} ${sysroot}/include/bits/syscall.h \
      | ${llvm-toolchain}/bin/clang --target=${platform.targetTriple} --sysroot=${sysroot} -E -P -x c - \
      > $out/std/os/linux/wasm32-syscalls.zig
    mkdir -p $out/libc/${target}
    install -m644 ${libcFile} $out/libc/${target}.conf
    ln -s ${llvm-toolchain}/bin/clang $out/libc/${target}/clang
    install -m644 ${clangConfig} $out/libc/${target}/clang.cfg
  '';

in
{
  inherit target;
  package =
    pkgs.runCommand "zig-wasm32-linux-${unwrapped.version}"
      {
        pname = "zig";
        inherit (unwrapped) version meta;
        passthru = { inherit unwrapped zigLib; };
      }
      ''
        mkdir -p $out/bin $out/lib
        # Zig finds lib/zig relative to the resolved executable.
        cp ${unwrapped}/bin/zig $out/bin/zig
        ln -s ${zigLib} $out/lib/zig
      '';
}
