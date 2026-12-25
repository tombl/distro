# Experiment: VS Code in the workspace. The guest side, for the kernel that has
# tmap() and dlopen(). Programs in this tree's own format don't run on it, so
# everything here is built with the toolchain of wip/dlopen, pinned.
#   nix build -f experiments/code linux agent root
let
  distro = builtins.getFlake "github:tombl/distro/4eea57175246df8688847b5e88cde00ce676c2e9";
  wasmpkgs = distro.legacyPackages.x86_64-linux;
  inherit (distro.inputs.nixpkgs) lib;
  pkgs = distro.inputs.nixpkgs.legacyPackages.x86_64-linux;
  inherit (wasmpkgs) stdenv;

  site = ../../apps/site;
  windows = site + "/src/windows";
  view-src = ../../packages/lowland/src/pkgs/view;
  source =
    file:
    let
      pin = lib.importJSON file;
    in
    pkgs.runCommand "source" { } ''
      mkdir $out
      tar -xf ${
        pkgs.fetchurl {
          inherit (pin) url;
          hash = pin.integrity;
        }
      } -C $out --strip-components=1
    '';
  pico = source (windows + "/lib/picohttpparser.json");
  wslay = source (windows + "/terminal/wslay.json");
in
rec {
  inherit wasmpkgs pkgs;

  # The workspace gets its address by DHCP as it boots, and VS Code watches
  # files with inotify.
  linux = wasmpkgs.linux.overrideAttrs (old: {
    buildPhase =
      lib.replaceStrings
        [ "make vmlinux.wasm" ]
        [
          ''
            bash scripts/config --enable IP_PNP_DHCP --enable INOTIFY_USER
            make olddefconfig
            grep -x CONFIG_INOTIFY_USER=y .config
            make vmlinux.wasm''
        ]
        old.buildPhase;
  });

  # Kernel memory that grows by an eighth, not to twice its size.
  linux-eighth = linux.overrideAttrs (old: {
    buildPhase = ''
      substituteInPlace arch/wasm/mm/page.c \
        --replace-fail 'min(2 * current_pages, max_pfn)' 'min(current_pages + current_pages / 8, max_pfn)'
    ''
    + old.buildPhase;
  });

  agent = (wasmpkgs.callPackage ../../bootstrap/guest-agent.nix { }).initramfs;

  # What packages.ts builds, as one package.
  apps = stdenv.mkDerivation {
    name = "workspace-apps";
    buildInputs = [ wasmpkgs.openssl ];
    dontUnpack = true;
    buildPhase = ''
      runHook preBuild
      mkdir -p bin include/lowland
      cp ${view-src}/view.h include/lowland/
      $CC -Wall -O2 -I${view-src} -o bin/view ${view-src}/view.c
      for app in edit files pick plot preview processes; do
        $CC -Os -Wall -Iinclude -I${pico} -I${windows}/lib ${windows}/$app/$app.c \
          ${windows}/lib/http.c ${pico}/picohttpparser.c -o bin/$app
      done
      $CC -Os -Wall -Iinclude -I${pico} -I${wslay}/lib/includes -I${windows}/lib \
        -DWSLAY_VERSION='"1.1.1"' -DHAVE_ARPA_INET_H -DHAVE_NETINET_IN_H \
        ${windows}/terminal/terminal.c ${pico}/picohttpparser.c ${wslay}/lib/wslay_*.c \
        -lcrypto -o bin/terminal
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      install -Dm755 -t $out/usr/bin bin/*
      runHook postInstall
    '';
  };

  # Merged into one root by image.sh, with the pages and VS Code.
  root = pkgs.runCommand "code-root" { } ''
    mkdir $out
    for package in ${
      toString (
        [ apps ]
        ++ (with wasmpkgs; [
          busybox
          bash
          git
          sqlite3
          ca-certificates
          musl-loader
          libcxx
        ])
      )
    }; do
      cp -a $package/. $out/
      chmod -R u+w $out
    done
  '';

  # For VS Code's search.
  inherit (wasmpkgs.rust-cli-matrix.candidates) ripgrep;

  # VS Code's native modules, at the versions code-server 4.151.0 has, as the
  # .node files that Node loads with dlopen(). They import Node-API and libuv
  # from the program that loads them.
  addons =
    let
      npm =
        name: version: hash:
        pkgs.fetchzip {
          url = "https://registry.npmjs.org/${name}/-/${baseNameOf name}-${version}.tgz";
          inherit hash;
        };
      headers = builtins.fetchTarball {
        url = "https://nodejs.org/dist/v26.15.1/node-v26.15.1-headers.tar.gz";
        sha256 = "0i28rndsfgdwy5rjanlikwx1fhvwzsffw9rwgsj3f7ik19hk3wvw";
      };
      api7 = npm "node-addon-api" "7.1.1" "sha256-7oI3hY1pc+F/YoqyL58Fg+yeqwQGzl4OJVKBdSG/rRc=";
      api8 = npm "node-addon-api" "8.5.0" "sha256-HR6DHo2+if8GVS2j/h3BqhQkHuUFdTGAgRjRMhz2HzQ=";
      node-pty = npm "node-pty" "1.2.0-beta.19" "sha256-MwFvkbbWa3UGR2Fe6sU1/k67y7ikI9CLLbsT02kGXl4=";
      spdlog = npm "@vscode/spdlog" "0.15.8" "sha256-JjAuWiYa6V6qjnoh62lRa08GfmFi3YiV3CS1wnEF6+E=";
      sqlite =
        npm "@vscode/sqlite3" "5.1.12-vscode"
          "sha256-84MKvGRSxb5qqxc9EZAS3v+3TPGkD2arOzp1duE9Lcg=";
      watchdog =
        npm "@vscode/native-watchdog" "1.4.6"
          "sha256-DJhE4SoKVQudyAaB5ONz0ivSKJu+tQtSmIQQtStLPK4=";
      watcher = npm "@parcel/watcher" "2.5.6" "sha256-5cG0U6Vx4JtPZWNp+Mq9OgytmOyHlkaDl762KCE3b7U=";
    in
    stdenv.mkDerivation {
      name = "vscode-addons";
      dontUnpack = true;
      buildPhase = ''
        runHook preBuild
        cp -r ${node-pty} node-pty && chmod -R u+w node-pty
        patch -d node-pty -p1 <${./node-pty.patch}
        # Node-API's headers take any wasm for Emscripten or WASI: no threads, and
        # imports from a module named napi, not from the program.
        # addon NAME-ADDON-API NAME FLAGS...
        addon() {
          local api=$1 name=$2
          shift 2
          echo "$name.node"
          $CXX -std=c++20 -O2 -fPIC -shared -I${headers}/include/node -I$api \
            -DNAPI_HAS_THREADS=1 '-DNAPI_EXTERN=__attribute__((visibility("default")))' \
            -DBUILDING_NODE_EXTENSION -DNODE_GYP_MODULE_NAME=''${name//-/_} \
            -o $name.node "$@"
        }
        except="-DNAPI_CPP_EXCEPTIONS -DNODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS"
        addon ${api7} pty $except node-pty/src/unix/pty.cc
        addon ${api7} spdlog $except -DFMT_CONSTEVAL= -I${spdlog}/deps/spdlog/include \
          ${spdlog}/src/main.cc ${spdlog}/src/logger.cc
        addon ${api7} watchdog ${watchdog}/src/watchdog.cc
        # It takes any wasm32 for Emscripten, without threads or inotify.
        cp -r ${watcher} watcher && chmod -R u+w watcher
        sed -i 's/__wasm32__/__EMSCRIPTEN__/' watcher/src/*.{cc,hh}
        (
          cd watcher/src
          echo binding.cc Watcher.cc Backend.cc DirTree.cc Glob.cc Debounce.cc \
            watchman/BSER.cc watchman/WatchmanBackend.cc shared/BruteForceBackend.cc \
            linux/InotifyBackend.cc unix/legacy.cc | tr ' ' '\n' | sed "s|^|$PWD/|"
        ) >watcher.txt
        addon ${api7} watcher -DNAPI_DISABLE_CPP_EXCEPTIONS -DWATCHMAN -DINOTIFY -DBRUTE_FORCE \
          $(cat watcher.txt)
        tar -xf ${sqlite}/deps/sqlite-autoconf-3390400.tar.gz
        defines="-DNDEBUG -DSQLITE_THREADSAFE=1 -DHAVE_USLEEP=1 -DSQLITE_ENABLE_FTS3
          -DSQLITE_ENABLE_FTS4 -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_RTREE
          -DSQLITE_ENABLE_DBSTAT_VTAB=1 -DSQLITE_ENABLE_MATH_FUNCTIONS
          -DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0"
        $CC -O2 -fPIC $defines -c sqlite-autoconf-3390400/sqlite3.c
        addon ${api8} vscode-sqlite3 $except $defines -Isqlite-autoconf-3390400 \
          ${sqlite}/src/{backup,database,node_sqlite3,statement}.cc sqlite3.o
        runHook postBuild
      '';
      # The paths that the modules' own loaders look at.
      installPhase = ''
        runHook preInstall
        install -D pty.node $out/node-pty/build/Release/pty.node
        install -D spdlog.node $out/@vscode/spdlog/build/Release/spdlog.node
        install -D watchdog.node $out/@vscode/native-watchdog/build/Release/watchdog.node
        install -D watcher.node $out/@parcel/watcher/build/Release/watcher.node
        install -D vscode-sqlite3.node $out/@vscode/sqlite3/build/Release/vscode-sqlite3.node
        runHook postInstall
      '';
    };

  # wip/dlopen's own tests, to run on this tree's library.
  tests =
    let
      from = distro + "/distro/by-name/basic-init/tests";
    in
    stdenv.mkDerivation {
      name = "code-tests";
      dontUnpack = true;
      buildPhase = ''
        runHook preBuild
        cp -r ${from} tests && chmod -R u+w tests && cd tests/dlopen
        $CC -fPIC -shared -Wl,-soname,libone.so -o libone.so one.c
        $CC -fPIC -shared -o libtwo.so two.c
        $CC -fPIC -pie -Wl,--max-memory=536870912 -o dlopen main.c libone.so
        cd ..
        $CC -o tmap tmap.c
        $CC -o pass-socket ${./pass-socket.c}
        $CC -o pty ${./pty.c}
        $CC -o inotify ${./inotify.c}
        mkdir modules
        for wat in *.wat; do ${pkgs.wasm-tools}/bin/wasm-tools parse $wat -o modules/$(basename $wat .wat); done
        cd ..
        runHook postBuild
      '';
      installPhase = ''
        runHook preInstall
        install -D -t $out/usr/bin tests/dlopen/dlopen tests/tmap tests/{pass-socket,pty,inotify}
        install -D -t $out/bin tests/modules/*
        install -D -t $out/lib tests/dlopen/lib{one,two}.so
        runHook postInstall
      '';
    };
}
