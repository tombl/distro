{
  age,
  buildGoModule,
  buildGoModuleCgo,
  busybox,
  caddy,
  fzf,
  go-compat,
  go-toolchain,
  lib,
  pkgs,
  restic,
  vm-test,
  yq,
  zlib,
}:

let
  mkTests =
    {
      name,
      src,
      packages,
      vendorHash ? null,
      builder ? buildGoModule,
      tags ? [ ],
      env ? { },
      patches ? [ ],
    }:
    builder {
      pname = "go-${name}-tests";
      version = "0.0.0";
      inherit
        src
        vendorHash
        env
        patches
        ;

      postConfigure = lib.optionalString (name != "x-sys" && vendorHash != null) go-compat.prepareVendor;

      buildPhase = ''
        runHook preBuild
        ${lib.concatMapStringsSep "\n" (
          package:
          let
            binary = if package == "." then name else lib.replaceStrings [ "./" "/" ] [ "" "-" ] package;
          in
          "go test -c ${
            lib.optionalString (tags != [ ]) "-tags=${lib.concatStringsSep "," tags}"
          } -ldflags=-buildid= -o ${name}-${binary}.test ${package}"
        ) packages}
        runHook postBuild
      '';

      installPhase = ''
        runHook preInstall
        mkdir -p $out/bin
        install -m755 *.test $out/bin/
        runHook postInstall
      '';
    };

  libraryTests = {
    x-sys = mkTests {
      name = "x-sys";
      src = go-compat.xSys;
      packages = [ "./unix" ];
    };

    x-term = mkTests {
      name = "x-term";
      src = go-compat.xTerm;
      packages = [ "." ];
      vendorHash = "sha256-zKah7N80wT2ZZIzcw0rjh/gEL6xVxii8CdoT13b9fLY=";
    };

    x-net = mkTests {
      name = "x-net";
      src = go-compat.xNet;
      packages = [
        "./dns/dnsmessage"
        "./http/httpguts"
        "./http/httpproxy"
        "./proxy"
        "./websocket"
      ];
      vendorHash = "sha256-JSklT/mRq/bDEi11Z63v9HkVt9RS+fYuj/lhupMdK3s=";
    };

    x-crypto = mkTests {
      name = "x-crypto";
      src = go-compat.xCrypto;
      packages = [
        "./argon2"
        "./bcrypt"
        "./chacha20poly1305"
        "./ssh"
      ];
      vendorHash = "sha256-BW8Qqz/Fq2SNVV3rBFBozPzDdLLr36SXTxj6ZcdXVdo=";
    };
  };

  programTests =
    program: packages:
    mkTests {
      name = program.pname;
      inherit (program) src;
      inherit packages;
      vendorHash = program.goModules.outputHash;
    };

  applicationTests = {
    go-sqlite3 = mkTests {
      name = "go-sqlite3";
      src = pkgs.fetchFromGitHub {
        owner = "mattn";
        repo = "go-sqlite3";
        rev = "v1.14.50";
        hash = "sha256-8MBHaa9DYeXn2D9QARW4AR4l8gmhqAE5+XaRXyvjP5Q=";
      };
      packages = [ "." ];
      builder = buildGoModuleCgo;
      tags = [ "sqlite_omit_load_extension" ];
      env.NIX_CFLAGS_COMPILE = "-DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0";
      patches = [ ./go-sqlite3-wasm.patch ];
    };

    age = programTests age [ "." ];
    caddy = programTests caddy [
      "."
      "./caddyconfig/caddyfile"
    ];
    fzf = programTests fzf [ "./src" ];
    restic = programTests restic [
      "./internal/crypto"
      "./internal/restic"
    ];
    yq = programTests yq [ "./pkg/yqlib" ];
  };

  cgoPrototype = buildGoModuleCgo {
    pname = "go-static-cgo-prototype";
    version = "0.0.0";
    src = go-toolchain.src + "/misc/wasm/linux/cgo-prototype";
    vendorHash = null;

    buildPhase = ''
      runHook preBuild
      go build -ldflags=-buildid= -o static-cgo-prototype .
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      mkdir -p $out/bin
      install -m755 static-cgo-prototype $out/bin/
      runHook postInstall
    '';
  };

  # A cgo program linking a distro C library from buildInputs.
  cgoZlib = buildGoModuleCgo {
    pname = "go-cgo-zlib";
    version = "0.0.0";
    src = ./cgo-zlib;
    vendorHash = null;
    buildInputs = [ zlib ];

    buildPhase = ''
      runHook preBuild
      go build -ldflags=-buildid= -o cgo-zlib .
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      mkdir -p $out/bin
      install -m755 cgo-zlib $out/bin/
      runHook postInstall
    '';
  };

  tests =
    libraryTests
    // applicationTests
    // {
      cgo-prototype = cgoPrototype;
      cgo-zlib = cgoZlib;
    };

  # The compiler deliberately uses the conventional FHS zoneinfo path in the
  # guest. Include the database so cgo ecosystem tests exercise named local
  # time zones rather than inheriting a minimal-initramfs omission.
  zoneinfo = pkgs.runCommand "go-ecosystem-zoneinfo" { } ''
    mkdir -p $out/usr/share
    cp -r ${pkgs.tzdata}/share/zoneinfo $out/usr/share/zoneinfo
  '';

  guestCheck = vm-test.installedTest {
    name = "go-ecosystem";
    cpus = 2;
    size = "1G";
    init = ./guest-test.sh;
    contents = [
      busybox
      zoneinfo
    ]
    ++ lib.attrValues tests;
  };
in
{
  inherit tests;
  package = (pkgs.linkFarm "go-ecosystem-tests" tests).overrideAttrs (_: {
    passthru.checks.guest = guestCheck;
  });
  recurseForDerivations = true;
}
