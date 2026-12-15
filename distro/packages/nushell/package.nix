{
  busybox,
  ca-certificates,
  pkgs,
  rustPlatform,
  vm-test,
  zstd,
}:

let
  upstream = pkgs.nushell;
  nushell = rustPlatform.buildRustPackage {
    pname = "nushell";
    inherit (upstream) version src cargoDeps;
    # Use nixpkgs' lockfile and certificate updates with its vendored sources.
    # Keep the default features. The idx commands use an mmap-backed index
    # which the wasm32 build excludes through its fff-search dependency.
    patches = upstream.patches ++ [
      ./linux-on-wasm.patch
      ./posix-spawn.patch
    ];
    cargoBuildFlags = [
      "--bin"
      "nu"
    ];
    cargoTestFlags = [
      "--bin"
      "nu"
    ];
    nativeBuildInputs = [ pkgs.pkg-config ];
    buildInputs = [ zstd ];
    meta = {
      inherit (upstream.meta)
        description
        homepage
        license
        mainProgram
        ;
    };

    passthru.apk.depends = [ "ca-certificates" ];
    passthru.checks.guest = vm-test.installedTest {
      name = "nushell";
      cpus = 2;
      init = ./guest-test.sh;
      contents = [
        busybox
        ca-certificates
        nushell
      ];
    };
  };
in
nushell
