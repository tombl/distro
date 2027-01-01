# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
#
# The part of the library that boots a kernel, for vm-test.
{
  lib,
  linux,
  pkgs,
}:

let
  src = lib.fileset.toSource {
    root = ../..;
    # Only what it needs, so that nothing else reruns the kernel's tests.
    fileset = lib.fileset.intersection (lib.fileset.fileFilter (file: !file.hasExt "test.ts") ../..) (
      lib.fileset.unions [
        ../../tsconfig.base.json
        ./tsconfig.json
        ./tsconfig.web.json
        ./src/abort.ts
        ./src/assert.ts
        ./src/bytes
        ./src/devices
        ./src/disposal.ts
        ./src/machine
        ./src/memory.ts
        ./src/platform.ts
        ./src/virtio
      ]
    );
  };
in
pkgs.runCommand "lowland-machine" { nativeBuildInputs = [ pkgs.typescript ]; } ''
  tsc --project ${src}/packages/lowland/tsconfig.web.json --noEmit false --outDir $out/dist
  cp ${linux}/vmlinux.wasm $out/
  echo '{ "type": "module" }' > $out/package.json
''
