{
  apk,
  apk-tools,
  busybox,
  ca-certificates,
  go-compat,
  go-toolchain,
  lib,
  pkgs,
  vm-test,
}:

let
  compiler = go-toolchain.package;
  go = pkgs.runCommand "go-${builtins.head (lib.splitString "-" compiler.version)}" {
    nativeBuildInputs = [ compiler ];
    inherit (go-compat) ports;
    source = compiler.src;
    allowedReferences = [ ];
    meta = {
      description = "Experimental Go compiler and tools for Linux on Wasm";
      license = lib.licenses.bsd3;
      mainProgram = "go";
    };
    passthru.checks.guest = vm-test.installedTest {
      name = "go-first-project";
      cpus = 2;
      size = "1G";
      contents = [
        apk-tools
        busybox
        ca-certificates
        repository
      ];
      init = ./guest-test.sh;
    };
  } (builtins.readFile ./build.sh);

  index = apk.mkRepository {
    name = "go-test";
    packages = { inherit go; };
  };
  repository = pkgs.runCommand "go-test-repository-1" { } ''
    mkdir -p "$out/repo"
    cp -r ${index}/. "$out/repo/"
  '';
in
go
