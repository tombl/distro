{
  bytes,
  callPackage,
  pkgs,
  lib,
  kernel,
  linux-guest,
  node-workspace,
  test-assets,
}:

let
  rootfs = callPackage ./rootfs.nix { };

  app = pkgs.stdenvNoCC.mkDerivation {
    pname = "runner-app";
    version = "0.0.0";
    src = node-workspace.source [
      "packages/bytes"
      "packages/kernel"
      # @lowland/guest is the built package, linked in below.
      "packages/runner/src"
      "scripts/pack-package.mjs"
      "scripts/packages.mjs"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = [
      pkgs.nodejs_26
      pkgs.pnpmConfigHook
      node-workspace.pnpm
    ];

    buildPhase = ''
      runHook preBuild

      cp ${kernel}/vmlinux.wasm packages/kernel/vmlinux.wasm
      cp -r ${kernel}/dist packages/kernel/dist
      cp -r ${bytes}/dist packages/bytes/dist
      rm packages/runner/node_modules/@lowland/guest
      ln -s ${linux-guest} packages/runner/node_modules/@lowland/guest

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out/node_modules/@lowland/bytes $out/node_modules/@tombl
      cp packages/runner/src/run.ts $out/run.ts
      cp packages/runner/src/disk-worker.ts $out/disk-worker.ts
      cp packages/runner/src/shares.ts $out/shares.ts
      cp packages/runner/package.json $out/package.json
      cp -RL ${bytes}/. $out/node_modules/@lowland/bytes/
      cp -RL packages/runner/node_modules/@lowland/kernel $out/node_modules/@lowland/kernel
      mkdir $out/node_modules/@lowland/guest
      cp ${linux-guest}/package.json $out/node_modules/@lowland/guest/package.json
      cp -r ${linux-guest}/dist $out/node_modules/@lowland/guest/dist

      runHook postInstall
    '';
  };

  package = pkgs.writeShellScriptBin "wasm-linux-runner" ''
    has_disk=0
    for arg in "$@"; do
      case "$arg" in
        --disk | --disk=*) has_disk=1 ;;
      esac
    done

    disk_args=()
    if [ "$has_disk" -eq 0 ]; then
      disk_args=(--disk ${rootfs})
    fi

    exec ${lib.getExe pkgs.nodejs_26} ${app}/run.ts \
      "''${disk_args[@]}" "$@"
  '';

  integration = node-workspace.mkTest {
    name = "linux-runner-integration-test";
    paths = [ "packages/runner" ];
    built = { inherit bytes kernel linux-guest; };
    assets = test-assets.select [
      "boot.cpio"
      "runner-console.erofs"
      "runner-lifecycle.ext4"
      "runner-rootfs.erofs"
    ];
    command = ''
      pnpm --filter=@lowland/linux-runner check
      timeout --kill-after=5 300 pnpm --filter=@lowland/linux-runner test
    '';
  };
in
package
// {
  inherit rootfs;
  tests = {
    tests = integration;
    rootfs = rootfs.tests;
  };
}
