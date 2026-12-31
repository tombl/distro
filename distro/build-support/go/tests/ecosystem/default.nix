{
  age,
  buildGoModule,
  busybox,
  caddy,
  fzf,
  go-compat,
  lib,
  pkgs,
  restic,
  vm-test,
  yq,
  zlib,
}:

let
  # Nixpkgs can compile upstream tests without executing target code.
  mkTests =
    name: args:
    buildGoModule (
      {
        pname = "go-${name}-tests";
        version = "0.0.0";
        vendorHash = null;
        buildTestBinaries = true;
      }
      // args
    );

  libraryTests = {
    x-sys = mkTests "x-sys" {
      src = go-compat.xSys;
      subPackages = [ "unix" ];
    };

    x-term = mkTests "x-term" {
      src = go-compat.xTerm;
      subPackages = [ "." ];
      vendorHash = "sha256-xQzSDI6HxAKrZ9hMvwCLDYVWapZN3BgI380EwtJQGPY=";
    };

    x-net = mkTests "x-net" {
      src = go-compat.xNet;
      subPackages = [
        "dns/dnsmessage"
        "http/httpguts"
        "http/httpproxy"
        "proxy"
        "websocket"
      ];
      vendorHash = "sha256-81iVkCH7dGLBiJVUVXmEERjzBzhDkrpMUcmnNR2WnP4=";
    };

    x-crypto = mkTests "x-crypto" {
      src = go-compat.xCrypto;
      subPackages = [
        "argon2"
        "bcrypt"
        "chacha20poly1305"
        "ssh"
      ];
      vendorHash = "sha256-ZBV19Le5Mk9kucuci04Qd2okNZrXcXW03UVVXcbghfM=";
    };
  };

  programTests =
    program: packages:
    (mkTests program.pname {
      inherit (program) src vendorHash;
      subPackages = packages;
    }).overrideAttrs
      { inherit (program) goModules; };

  applicationTests = {
    go-sqlite3 = mkTests "go-sqlite3" {
      src = go-compat.goSqlite3;
      subPackages = [ "." ];
      env.CGO_ENABLED = 1;
    };

    age = programTests age [ "." ];
    caddy = programTests caddy [
      "."
      "caddyconfig/caddyfile"
    ];
    fzf = programTests fzf [ "src" ];
    restic = programTests restic [
      "internal/crypto"
      "internal/restic"
    ];
    yq = programTests yq [ "pkg/yqlib" ];
  };

  # The static cgo ABI on its own: pointer, aggregate and errno calls, C
  # function pointers, C-to-Go callbacks from Go- and C-created pthreads, C
  # thread-local storage, retired locked threads, and libc environment and
  # credential calls. The library checks above do not reach most of these.
  cgoAbi = buildGoModule {
    env.CGO_ENABLED = 1;
    pname = "go-cgo-abi";
    version = "0.0.0";
    src = ./cgo-abi;
    vendorHash = null;
    subPackages = [ "." ];
  };

  # A cgo program linking a distro C library from buildInputs.
  cgoZlib = buildGoModule {
    env.CGO_ENABLED = 1;
    pname = "go-cgo-zlib";
    version = "0.0.0";
    src = ./cgo-zlib;
    vendorHash = null;
    buildInputs = [ zlib ];
    subPackages = [ "." ];
  };

  tests =
    libraryTests
    // applicationTests
    // {
      cgo-abi = cgoAbi;
      cgo-zlib = cgoZlib;
    };

  # The compiler deliberately uses the conventional FHS zoneinfo path in the
  # guest. Include the database so cgo ecosystem tests exercise named local
  # time zones rather than inheriting a minimal-initramfs omission.
  zoneinfo = pkgs.runCommand "go-ecosystem-zoneinfo" { } ''
    mkdir -p $out/usr/share
    cp -r ${pkgs.tzdata}/share/zoneinfo $out/usr/share/zoneinfo
  '';

  # Only the upstream fixtures these suites open relative to their package.
  fixtures = pkgs.runCommand "go-test-fixtures" { } ''
    mkdir -p $out/fixtures/{age,caddy/caddytest/integration,caddyfile,yqlib/pkg/yqlib}
    cp -r ${age.src}/testdata $out/fixtures/age/
    cp -r ${caddy.src}/caddytest/integration/testdata $out/fixtures/caddy/caddytest/integration/
    cp -r ${caddy.src}/caddyconfig/caddyfile/testdata $out/fixtures/caddyfile/
    cp -r ${yq.src}/pkg/yqlib/doc $out/fixtures/yqlib/pkg/yqlib/
    cp -r ${yq.src}/examples $out/fixtures/yqlib/
  '';

  guestCheck = vm-test.installedTest {
    name = "go-ecosystem";
    cpus = 2;
    size = "1G";
    init = ./guest-test.sh;
    contents = [
      busybox
      zoneinfo
      fixtures
    ]
    ++ lib.attrValues tests;
  };
in
(pkgs.linkFarm "go-ecosystem-tests" tests).overrideAttrs {
  passthru.tests.guest = guestCheck;
}
