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

  # The workspace gets its address by DHCP as it boots.
  linux = wasmpkgs.linux.overrideAttrs (old: {
    buildPhase =
      lib.replaceStrings
        [ "make vmlinux.wasm" ]
        [
          ''
            bash scripts/config --enable IP_PNP_DHCP
            make olddefconfig
            make vmlinux.wasm''
        ]
        old.buildPhase;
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
        mkdir modules
        for wat in *.wat; do ${pkgs.wasm-tools}/bin/wasm-tools parse $wat -o modules/$(basename $wat .wat); done
        cd ..
        runHook postBuild
      '';
      installPhase = ''
        runHook preInstall
        install -D -t $out/usr/bin tests/dlopen/dlopen tests/tmap tests/pass-socket
        install -D -t $out/bin tests/modules/*
        install -D -t $out/lib tests/dlopen/lib{one,two}.so
        runHook postInstall
      '';
    };
}
