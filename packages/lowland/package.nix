{
  callPackage,
  guest-agent,
  lib,
  linux,
  node-workspace,
  pkgs,
}:

let
  # The canonical system image that lowland/image attaches.
  rootfs = callPackage ./rootfs.nix { };
  builderImage = callPackage ./builder.nix { };

  # The files the package loads relative to its modules, from assets/, by
  # role. Each name must match the `new URL("../../assets/…")` that loads it
  # in packages/lowland/src, and nothing else names them.
  assets = {
    kernel = {
      name = "vmlinux.wasm";
      path = "${linux}/vmlinux.wasm";
    };
    agent = {
      name = "agent.cpio";
      path = guest-agent.initramfs;
    };
    rootfs = {
      name = "rootfs.erofs";
      path = rootfs;
    };
    builder = {
      name = "builder.erofs";
      path = builderImage;
    };
  };

  inherit ((builtins.fromJSON (builtins.readFile ./package.json))) version;

  # Every step runs pnpm in the workspace the source paths give.
  workspaceBuild =
    {
      pname,
      paths,
      buildPhase,
      installPhase,
      nativeBuildInputs ? [ ],
      passthru ? { },
    }:
    pkgs.stdenvNoCC.mkDerivation {
      inherit
        pname
        version
        buildPhase
        installPhase
        passthru
        ;
      src = node-workspace.source ([ "tsconfig.base.json" ] ++ paths);
      env.CI = "true";
      pnpmDeps = node-workspace.deps;
      nativeBuildInputs = [
        pkgs.nodejs_26
        pkgs.pnpmConfigHook
        node-workspace.pnpm
      ]
      ++ nativeBuildInputs;
    };

  # The machine and its devices alone, compiled without Node's types and unit-tested.
  # vm-test boots kernels through it, so those checks rerun only when the
  # machine or the kernel changes, not the rest of the package.
  machine = workspaceBuild {
    pname = "lowland-machine";
    nativeBuildInputs = [ pkgs.wasm-tools ];
    paths = [
      "packages/lowland/package.json"
      "packages/lowland/tsconfig.json"
      "packages/lowland/scripts/bundle-worker.ts"
      "packages/lowland/src/bytes"
      "packages/lowland/src/devices"
      "packages/lowland/src/internal"
      "packages/lowland/src/machine"
      "packages/lowland/src/virtio"
      "packages/lowland/test/machine"
      "packages/lowland/src/network/ethernet.ts"
    ];
    buildPhase = ''
      runHook preBuild

      cd packages/lowland
      echo '{ "extends": "./tsconfig.json", "compilerOptions": { "types": [] }, "include": ["src/machine/**/*.ts", "src/devices/**/*.ts"] }' \
        >tsconfig.machine.json
      pnpm exec tsc -p tsconfig.machine.json
      node scripts/bundle-worker.ts
      pnpm run test:machine

      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall

      mkdir -p $out/assets
      cp -r dist $out/dist
      # Entry points outside this part fail to resolve.
      cp package.json $out/package.json
      cp ${assets.kernel.path} $out/assets/${assets.kernel.name}

      runHook postInstall
    '';
  };

  # The compiled package without its assets. Tests are left to the checks, so
  # a change to them rebuilds nothing that depends on the JavaScript.
  dist = workspaceBuild {
    pname = "lowland-dist";
    paths = [
      "packages/lowland/scripts/bundle-worker.ts"
      "packages/lowland/scripts/copy-patches.ts"
      "packages/lowland/src"
      "packages/lowland/tsconfig.json"
      "packages/lowland/tsconfig.web.json"
    ];
    buildPhase = ''
      runHook preBuild

      cd packages/lowland
      pnpm exec tsc --noEmit
      pnpm exec tsc -p tsconfig.web.json
      pnpm run build

      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall

      mkdir -p $out
      cp -r dist $out/dist

      runHook postInstall
    '';
  };

  # The workspace with the compiled package and every asset in place.
  materialize = node-workspace.installBuilt {
    lowland = dist;
    assets = lib.attrValues assets;
  };

  package = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland";
    inherit version;
    src = node-workspace.source [
      "packages/lowland/LICENSE"
      "packages/lowland/README.md"
      "packages/lowland/licenses"
      "scripts/pack-package.ts"
      "scripts/packages.ts"
    ];
    nativeBuildInputs = [ pkgs.nodejs_26 ];

    buildPhase = ''
      runHook preBuild

      export HOME=$TMPDIR
      ${materialize}

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out
      node scripts/pack-package.ts packages/lowland --out $out/package.tgz
      tar -xzf $out/package.tgz --strip-components=1 -C $out

      runHook postInstall
    '';

  };

in
package
// {
  inherit
    assets
    builderImage
    dist
    machine
    rootfs
    ;
}
