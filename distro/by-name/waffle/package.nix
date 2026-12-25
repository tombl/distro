# Reads WebAssembly into an SSA form and writes it back, for tools that change
# compiled programs. weval is one. It runs on the build platform.
#
# The patches add what our compiler emits: shared memories, atomics and
# exceptions.
{
  lib,
  pkgs,
  busybox,
  rust-smoke,
  vm-test,
}:

pkgs.rustPlatform.buildRustPackage (finalAttrs: {
  pname = "waffle";
  version = "0.4.0";

  # Patched here, because weval builds on this source.
  src = pkgs.applyPatches {
    name = "waffle-source";
    src = pkgs.fetchFromGitHub {
      owner = "bytecodealliance";
      repo = "waffle";
      rev = "dad4f9cb1e05014c8e49648bc45e071aad54dca3"; # 0.4.0
      hash = "sha256-rNXE6p/US1sY5O6pbGRapoQJuQk1h6xfoaVbUCP2Oak=";
    };
    patches = lib.filesystem.listFilesRecursive ./patches;
  };
  # waffle is a library, and has none of its own.
  cargoLock.lockFile = ./Cargo.lock;
  postPatch = ''
    ln -s ${./Cargo.lock} Cargo.lock
  '';

  buildFeatures = [ "cli" ];

  # Our own programs still work after each function went through waffle.
  passthru.tests.roundtrip =
    let
      roundtrip =
        package: path:
        pkgs.runCommand package.name
          {
            inherit (package) pname version;
            nativeBuildInputs = [
              finalAttrs.finalPackage
              pkgs.wasm-tools
            ];
          }
          ''
            cp -a ${package} $out
            chmod -R u+w $out
            rm $out/${path}
            waffle-util roundtrip -i ${package}/${path} -o $out/${path}
            wasm-tools validate --features all $out/${path}
            if cmp -s ${package}/${path} $out/${path}; then
              echo "${path} did not go through waffle" >&2
              exit 1
            fi
            chmod 755 $out/${path}
          '';
    in
    vm-test.installedTest {
      name = "waffle-roundtrip";
      cpus = 4;
      init = ./roundtrip-test.sh;
      contents = [
        (roundtrip busybox "bin/busybox")
        (roundtrip rust-smoke "bin/rust-smoke")
      ];
    };

  meta = {
    description = "Library to analyse and change WebAssembly modules";
    homepage = "https://github.com/bytecodealliance/waffle";
    license = with lib.licenses; [
      asl20
      llvm-exception
    ];
    mainProgram = "waffle-util";
    # For the build machine, so it stays out of the APK repository.
    badPlatforms = [ lib.systems.inspect.patterns.isWasm ];
  };
})
