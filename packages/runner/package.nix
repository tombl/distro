{
  callPackage,
  pkgs,
  lib,
  lowland,
  node-workspace,
}:

let
  rootfs = callPackage ./rootfs.nix { };

  app = pkgs.stdenvNoCC.mkDerivation {
    pname = "runner-app";
    version = "0.0.0";
    src = node-workspace.source [
      # lowland is the built package, copied in below.
      "packages/runner/src"
      "scripts/pack-package.mjs"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = [
      pkgs.nodejs_26
      pkgs.pnpmConfigHook
      node-workspace.pnpm
    ];

    dontBuild = true;

    installPhase = ''
      runHook preInstall

      mkdir -p $out/node_modules/lowland
      cp packages/runner/src/run.ts $out/run.ts
      cp packages/runner/src/disk-worker.ts $out/disk-worker.ts
      cp packages/runner/src/shares.ts $out/shares.ts
      cp packages/runner/package.json $out/package.json
      cp -r ${lowland}/package.json ${lowland}/dist ${lowland}/vmlinux.wasm $out/node_modules/lowland/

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
in
package
// {
  inherit rootfs;
}
