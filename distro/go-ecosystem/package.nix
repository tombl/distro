{
  buildGoModule,
  buildGoModuleCgo,
  busybox,
  go-compat,
  go-toolchain,
  lib,
  pkgs,
  vm-test,
  zlib,
}:

let
  # These tests receive a fresh vendor tree from buildGoModule. Select the
  # same prepared sources as cmd/go by the version and checksum the upstream
  # project used. Never change an explicit replacement.
  prepareVendor = ''
    chmod -R u+w vendor
    while read -r marker module version replacement; do
      case "$marker $module" in
        "# golang.org/x/sys"|"# golang.org/x/net") ;;
        *) continue ;;
      esac
      if test -n "$replacement" || ! test -d "vendor/$module"; then
        continue
      fi
      sum=$(awk -v m="$module" -v v="$version" '$1 == m && $2 == v {print $3}' ${go-compat.ports}/ports.txt)
      if test -z "$sum" || ! grep -Fqx "$module $version $sum" go.sum; then
        echo "No matching Lowland source for $module@$version in go.sum" >&2
        exit 1
      fi
      rm -r "vendor/$module"
      cp -r "${go-compat.ports}/$module@$version/." "vendor/$module"
    done <vendor/modules.txt

    # go-isatty treats every wasm architecture as a browser-style sandbox.
    # linux/wasm has the ordinary Unix ioctl implementation instead.
    if test -f vendor/github.com/mattn/go-isatty/isatty_others.go; then
      sed -i \
        -e 's/|| wasm ||/|| (wasm \&\& !linux) ||/' \
        -e 's/|| wasm)/|| (wasm \&\& !linux))/' \
        -e 's/ tinygo wasm wasip1/ tinygo wasm,!linux wasip1/' \
        -e 's/ tinygo wasm$/ tinygo wasm,!linux/' \
        vendor/github.com/mattn/go-isatty/isatty_others.go
      grep -q 'wasm && !linux' vendor/github.com/mattn/go-isatty/isatty_others.go
    fi

    azure_runtime=vendor/github.com/Azure/azure-sdk-for-go/sdk/azcore/runtime
    if test -f "$azure_runtime/transport_default_dialer_other.go"; then
      substituteInPlace "$azure_runtime/transport_default_dialer_other.go" \
        --replace-fail '//go:build !wasm' '//go:build !wasm || (linux && wasm)'
    fi

    bbolt_common=vendor/go.etcd.io/bbolt/internal/common
    if test -d "$bbolt_common"; then
      install -m644 ${./bbolt_wasm.go} "$bbolt_common/bolt_wasm.go"
    fi
  '';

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

      postConfigure = lib.optionalString (name != "x-sys" && vendorHash != null) ''
        ${prepareVendor}
      '';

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

    yq = mkTests {
      name = "yq";
      src = pkgs.yq-go.src;
      packages = [ "./pkg/yqlib" ];
      vendorHash = pkgs.yq-go.goModules.outputHash;
    };

    age = mkTests {
      name = "age";
      src = pkgs.age.src;
      packages = [ "." ];
      vendorHash = pkgs.age.goModules.outputHash;
    };

    restic = mkTests {
      name = "restic";
      src = pkgs.restic.src;
      packages = [
        "./internal/crypto"
        "./internal/restic"
      ];
      vendorHash = pkgs.restic.goModules.outputHash;
    };

    caddy = mkTests {
      name = "caddy";
      src = pkgs.caddy.src;
      packages = [
        "."
        "./caddyconfig/caddyfile"
      ];
      vendorHash = pkgs.caddy.goModules.outputHash;
    };

    fzf = mkTests {
      name = "fzf";
      src = pkgs.fzf.src;
      packages = [ "./src" ];
      vendorHash = pkgs.fzf.goModules.outputHash;
    };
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

  tests = libraryTests // applicationTests;

  mkCandidate =
    {
      name,
      upstream,
      subPackages,
      tags ? [ ],
      ldflags ? [
        "-s"
        "-w"
      ],
    }:
    buildGoModule {
      pname = name;
      inherit (upstream) version src;
      vendorHash = upstream.goModules.outputHash;
      inherit
        ldflags
        subPackages
        tags
        ;
      postConfigure = prepareVendor;
    };

  candidates = {
    cgo-prototype = cgoPrototype;
    cgo-zlib = cgoZlib;

    yq = mkCandidate {
      name = "yq";
      upstream = pkgs.yq-go;
      subPackages = [ "." ];
    };

    age = mkCandidate {
      name = "age";
      upstream = pkgs.age;
      subPackages = [
        "./cmd/age"
        "./cmd/age-keygen"
      ];
    };

    restic = mkCandidate {
      name = "restic";
      upstream = pkgs.restic;
      subPackages = [ "./cmd/restic" ];
    };

    caddy = mkCandidate {
      name = "caddy";
      upstream = pkgs.caddy;
      subPackages = [ "./cmd/caddy" ];
      tags = [
        "nobadger"
        "nomysql"
        "nopgx"
      ];
    };

    fzf = mkCandidate {
      name = "fzf";
      upstream = pkgs.fzf;
      subPackages = [ "." ];
    };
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
    ++ lib.attrValues tests
    ++ lib.attrValues candidates;
  };
in
{
  inherit candidates tests;
  package =
    (pkgs.linkFarm "go-ecosystem-tests" (
      lib.mapAttrsToList (name: path: {
        name = "test-${name}";
        inherit path;
      }) tests
      ++ lib.mapAttrsToList (name: path: {
        name = "candidate-${name}";
        inherit path;
      }) candidates
    )).overrideAttrs
      (_: {
        passthru.checks.guest = guestCheck;
      });
  recurseForDerivations = true;
}
