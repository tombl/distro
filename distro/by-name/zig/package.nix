# The Zig compiler as a guest program, cross-built by zig-toolchain. It has no
# LLVM: its C backend writes the program as C, and the guest's own Clang
# compiles that and the project's C and C++ sources, and links them. Zig's own
# WebAssembly backend can't be used, because it has no thread-local variables or
# inline assembly.
{
  lib,
  pkgs,
  platform,
  stdenv,
  zig-toolchain,
  busybox,
  clang,
  vm-test,
}:

let
  inherit (zig-toolchain) version;

  # The source tree, with the same library changes as zig-toolchain and the
  # compiler's own.
  src = pkgs.applyPatches {
    name = "zig-${version}-wasm32-linux";
    src = zig-toolchain.source;
    patches = zig-toolchain.patches ++ [
      ./patches/0003-c-backend-webassembly-builtins-and-imports.patch
      ./patches/0004-build-programs-with-the-system-cc.patch
    ];
    postPatch = "cp ${zig-toolchain.syscalls} lib/std/os/linux/wasm32-syscalls.zig";
  };

  # What build.zig would generate.
  buildOptions = pkgs.writeText "zig-build-options.zig" ''
    pub const have_llvm = false;
    pub const llvm_has_m68k = false;
    pub const llvm_has_csky = false;
    pub const llvm_has_arc = false;
    pub const llvm_has_xtensa = false;
    pub const version: [:0]const u8 = "${version}";
    pub const semver = @import("std").SemanticVersion.parse(version) catch unreachable;
    pub const enable_debug_extensions = false;
    pub const enable_logging = false;
    pub const enable_link_snapshots = false;
    pub const enable_tracy = false;
    pub const value_tracing = false;
    pub const debug_gpa = false;
    pub const dev = .full;
    pub const io_mode: enum { threaded, evented } = .threaded;
    pub const value_interpret_mode = .direct;
    pub const skip_non_native = false;
  '';

  # A real project, its language server, with what its build.zig.zon names.
  zls = pkgs.fetchzip {
    url = "https://github.com/zigtools/zls/archive/refs/tags/0.17.1.tar.gz";
    hash = "sha256-Uumcr1z2C6Z+NJUAuVzZscqvLetJSffNiHIvJnoHUK0=";
  };
  zlsPackages = pkgs.linkFarm "zls-packages" {
    "diffz-0.0.1-G2tlISvOAQDORzPTSxDgiKwlHuADKeJMdJrw4kRfLufj" = pkgs.fetchzip {
      url = "https://github.com/ziglibs/diffz/archive/aac8aa99c436ab8277b0711922aad062c0167b12.tar.gz";
      hash = "sha256-GQ4iCZSSpVvdDQteoi02keLSqSoDOSQPH8eihum++Z0=";
    };
    "known_folders-0.0.0-Fy-PJiDLAAB98m3uYUzatrTb2mO2fpvwx2zpSroEtfbO" = pkgs.fetchzip {
      url = "https://github.com/ziglibs/known-folders/archive/6da0d0c41b78b9ed2d34fa364fcb81b5ebece6c4.tar.gz";
      hash = "sha256-F17Ivvsyyla2CBIh+kImc1O3AtD2yTDAGamzMVbVzuw=";
    };
    "lsp_kit-0.1.0-bi_PL9o2DADHS1PDra3MGz1MXnsboN_ewNvrc419z7Fb" = pkgs.fetchzip {
      url = "https://github.com/zigtools/lsp-kit/archive/3e1058db66079911fdde82f833fdce6856e0a706.tar.gz";
      hash = "sha256-vsTBPP9Rf7xoVyGyi3+j9a03mLqU/gwrdDKIpFTH2v0=";
    };
  };

  # Projects that build C, with what their build.zig.zon names and the changes
  # they need: no memory mappings, which SQLite's write-ahead log uses, no
  # shared libraries, and a WebAssembly that is Linux rather than a web page.
  minisign = pkgs.fetchFromGitHub {
    owner = "jedisct1";
    repo = "minisign";
    rev = "f395748aecdbfb85cbcd94e3eaf96865cb1e3859";
    hash = "sha256-5USvPdW/XwpUSDMD0fyOXK3474N+EL+tcGxwD6TFWI8=";
  };
  sqlite = pkgs.applyPatches {
    src = pkgs.fetchFromGitHub {
      owner = "vrischmann";
      repo = "zig-sqlite";
      rev = "1eba1e490629897e71dc3a23aad6fe9a319e0c82";
      hash = "sha256-9rLX7cTZr0YTqzIeEsdepiVVLJ40FiCp0vYa81Lg8vM=";
    };
    postPatch = ''
      substituteInPlace build.zig --replace-fail '"-std=c99");' \
        '"-std=c99"); try flags.appendSlice(b.allocator, &.{ "-DSQLITE_OMIT_WAL=1", "-DSQLITE_MAX_MMAP_SIZE=0" });'
      substituteInPlace sqlite.zig --replace-fail 'expectEqualStrings("wal"' 'expectEqualStrings("delete"'
    '';
  };
  sqlitePackages = pkgs.linkFarm "zig-sqlite-packages" {
    "N-V-__8AAH-mpwB7g3MnqYU-ooUBF1t99RP27dZ9addtMVXD" = pkgs.fetchzip {
      url = "https://www.sqlite.org/2025/sqlite-amalgamation-3490200.zip";
      hash = "sha256-zw9D86WTkqQlZIKcu2z808+4mc11bqct4GLnQsavDRw=";
    };
    "translate_c-2.0.2-Q_BUWvBNBwDnyehSiuAJmdFcMYHYGA-Jc3KiYdrV2Dqx" = pkgs.fetchzip {
      url = "https://codeberg.org/ziglang/translate-c/archive/cfac21f3199b2b02ce3fd7db652aa456421fe4ab.tar.gz";
      hash = "sha256-s3kHcl0SEgpTrPsjpzUsQS/6YDCfLCflj/HkIU59Kk0=";
    };
    "aro-0.0.0-JSD1QvCRNwC2O1Jkop9TO6sXb1U1vhrH8FnYK1VdEMKn" = pkgs.fetchzip {
      url = "https://codeberg.org/ziglang/arocc/archive/630d99ed60fe61ccabe721f1af60881f8b2adde3.tar.gz";
      hash = "sha256-lG+T8svTkI3pHJrgTNccZS5sU2pMOMTs2gZ8qbTH5dQ=";
    };
  };
  treeSitter = pkgs.applyPatches {
    src = pkgs.fetchFromGitHub {
      owner = "tree-sitter";
      repo = "zig-tree-sitter";
      tag = "v0.27.0";
      hash = "sha256-Tna6vOwngjIDupmbl5rdhyFC/p3FCaVOtfe6p+XDQow=";
    };
    postPatch = ''
      substituteInPlace build.zig --replace-fail 'b.lazyDependency("tree-sitter-c", .{' \
        'b.lazyDependency("tree-sitter-c", .{ .@"build-shared" = false,'
    '';
  };
  treeSitterPackages = pkgs.linkFarm "zig-tree-sitter-packages" {
    "tree_sitter-0.27.3-Tw2sR0cMDgAo3hYbVZcDMEVoSTcRFf9yGDlY-XKLl2MT" = pkgs.applyPatches {
      src = pkgs.fetchFromGitHub {
        owner = "tree-sitter";
        repo = "tree-sitter";
        tag = "v0.27.3";
        hash = "sha256-mHOBEzH6B20WCU5ITHxCZdM7vAPJJGhjBO/jxSmXx94=";
      };
      postPatch = ''
        sed -i -e 's/#ifdef __wasm__/#if defined(__wasm__) \&\& !defined(__linux__)/' \
          -e 's/#elif !defined(__wasm__)/#elif !defined(__wasm__) || defined(__linux__)/' lib/src/{language,tree}.[ch]
      '';
    };
    "tree_sitter_c-0.24.2-y5boS9NuQAAGYtxxyDF2a-AlubsuU6j37tHZiCOmKHRX" = pkgs.fetchFromGitHub {
      owner = "tree-sitter";
      repo = "tree-sitter-c";
      rev = "d15369af3cb6031badc69eb02c809f5894bd6234";
      hash = "sha256-O6I1uVXQcnjn8naXlg8eSaBM6mG/0EoLOuS/y32uAhQ=";
    };
  };

  # The packages every test of the compiler needs.
  mkTest =
    finalPackage: name: sources:
    vm-test.installedTest {
      name = "zig-${name}";
      cpus = 2;
      # Clang and Zig take 254 MB.
      size = "512M";
      init = ./tests + "/${name}-test.sh";
      contents = [
        busybox
        clang
        finalPackage
        (pkgs.runCommand "zig-${name}-sources" { } ''
          mkdir -p $out/usr/src
          ${sources}
        '')
      ];
    };
in
stdenv.mkDerivation (finalAttrs: {
  pname = "zig";
  inherit version src;

  strictDeps = true;
  dontConfigure = true;
  # Some of the links lead to what the clang package installs.
  dontCheckForBrokenSymlinks = true;

  buildPhase = ''
    runHook preBuild
    export ZIG_GLOBAL_CACHE_DIR=$TMPDIR/cache ZIG_LOCAL_CACHE_DIR=$TMPDIR/cache
    build() {
      ${zig-toolchain.compiler}/zig build-obj --zig-lib-dir $PWD/lib \
        -target ${platform.multiarchTriple} -mcpu ${zig-toolchain.cpu} \
        -fno-single-threaded -lc --libc ${zig-toolchain.libcPaths} \
        -fcompiler-rt -fstrip -j$NIX_BUILD_CORES "$@"
    }
    build -OReleaseSmall -femit-bin=zig.o --name zig \
      --dep build_options -Mroot=src/main.zig -Mbuild_options=${buildOptions}
    $CC zig.o -o zig -Wl,--max-memory=4294967296 -Wl,-z,stack-size=67108864

    # What runs build.zig, and what turns C headers into Zig. Other targets
    # compile these on first use, which takes minutes here because it passes
    # through C.
    build -OReleaseSafe -femit-bin=maker.o lib/compiler/Maker.zig
    $CC maker.o -o maker -Wl,--max-memory=2147483648 -Wl,-z,stack-size=16777216
    # Its source imports from the directory above, which must be the module's.
    echo 'pub const main = @import("translate-c/main.zig").main;' >lib/compiler/translate-c.zig
    build -OReleaseSmall -femit-bin=translate-c.o --name translate-c \
      --dep aro -Mroot=lib/compiler/translate-c.zig -Maro=lib/compiler/aro/aro.zig
    rm lib/compiler/translate-c.zig
    $CC translate-c.o -o translate-c -Wl,--max-memory=2147483648 -Wl,-z,stack-size=16777216

    # The viewer that -femit-docs adds to documentation, a program for browsers.
    ${zig-toolchain.compiler}/zig build-exe --zig-lib-dir $PWD/lib \
      -target wasm32-freestanding -mcpu generic+atomics+reference_types \
      -OReleaseSmall -fno-entry -rdynamic -femit-bin=docs.wasm --name docs \
      --dep Walk -Mroot=lib/docs/wasm/main.zig -MWalk=lib/docs/wasm/Walk.zig

    # Helpers the emitted C calls that Clang's builtins library doesn't have,
    # and the ones that C calls in Debug mode to report undefined behavior.
    for library in compiler_rt ubsan_rt; do
      ${zig-toolchain.compiler}/zig build-lib --zig-lib-dir $PWD/lib \
        -target ${platform.multiarchTriple} -mcpu ${zig-toolchain.cpu} \
        -lc --libc ${zig-toolchain.libcPaths} \
        -fno-single-threaded -fstrip -OReleaseSmall \
        -femit-bin=lib$library.a lib/$library.zig
    done
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    install -Dm755 zig $out/usr/bin/zig
    install -Dm755 -t $out/usr/lib/zig/prebuilt maker translate-c
    install -Dm644 -t $out/usr/lib/zig/prebuilt docs.wasm libcompiler_rt.a libubsan_rt.a
    # Not the sources of other systems' C libraries: the guest has its own.
    cp -r lib/. $out/usr/lib/zig
    chmod -R u+w $out/usr/lib/zig
    rm -r $out/usr/lib/zig/{include,libc,libcxx,libcxxabi,libtsan,libunwind}
    # Zig names every directory of headers to Clang. libc++ has two: one for
    # the target's configuration, and one that all targets share.
    mkdir $out/usr/lib/zig/{libcxx,libcxxabi}
    ln -s ../clang/${lib.versions.major clang.version}/include $out/usr/lib/zig/include
    ln -s ../../../include/${platform.multiarchTriple}/c++/v1 $out/usr/lib/zig/libcxx/include
    ln -s ../../../include/c++/v1 $out/usr/lib/zig/libcxxabi/include
    runHook postInstall
  '';

  passthru = {
    apk.depends = [ "clang" ];
    tests.build = mkTest finalAttrs.finalPackage "build" ''
      cp ${zig-toolchain.testProgram} $out/usr/src/full.zig
      cp -r ${./tests/project} $out/usr/src/project
    '';
    tests.zls = mkTest finalAttrs.finalPackage "zls" ''
      cp -r ${zls} $out/usr/src/zls
      cp -rL ${zlsPackages} $out/usr/src/zls-packages
    '';
    tests.minisign = mkTest finalAttrs.finalPackage "minisign" ''
      cp -r ${minisign} $out/usr/src/minisign
      # Signed by the build machine's own.
      cd $out/usr/src
      echo 'signed elsewhere' >message
      ${pkgs.buildPackages.minisign}/bin/minisign -G -W -p key.pub -s key
      ${pkgs.buildPackages.minisign}/bin/minisign -S -s key -m message
    '';
    tests.sqlite = mkTest finalAttrs.finalPackage "sqlite" ''
      cp -r ${sqlite} $out/usr/src/sqlite
      cp -rL ${sqlitePackages} $out/usr/src/sqlite-packages
    '';
    tests.tree-sitter = mkTest finalAttrs.finalPackage "tree-sitter" ''
      cp -r ${treeSitter} $out/usr/src/tree-sitter
      cp -rL ${treeSitterPackages} $out/usr/src/tree-sitter-packages
    '';
  };

  meta = {
    description = "Zig compiler and build system";
    homepage = "https://ziglang.org/";
    license = lib.licenses.mit;
  };
})
