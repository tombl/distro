{
  callPackage,
  linux,
  node-workspace,
  pkgs,
}:

let
  # The guest half of the protocol, built for the guest and booted from its
  # own initramfs.
  agent = callPackage ./agent/package.nix { };

  inherit ((builtins.fromJSON (builtins.readFile ./package.json))) version;
  nativeBuildInputs = [
    pkgs.nodejs_26
    pkgs.pnpmConfigHook
    node-workspace.pnpm
    pkgs.wasm-tools
  ];

  # The machine and its devices alone. vm-test boots kernels through it, so
  # those checks rerun only when the machine or the kernel changes, not the
  # rest of the package.
  machine = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland-machine";
    inherit version;
    src = node-workspace.sourceWithoutTests [
      "packages/lowland/scripts/copy-patches.ts"
      "packages/lowland/src/abort.ts"
      "packages/lowland/src/assert.ts"
      "packages/lowland/src/bytes"
      "packages/lowland/src/devices"
      "packages/lowland/src/disposal.ts"
      "packages/lowland/src/machine"
      "packages/lowland/src/platform.ts"
      "packages/lowland/src/virtio"
      "packages/lowland/tsconfig.json"
      "packages/lowland/wat.js"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    inherit nativeBuildInputs;

    buildPhase = ''
      runHook preBuild

      pnpm --filter=lowland build

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out
      cp -r packages/lowland/dist $out/dist
      cp ${linux}/vmlinux.wasm packages/lowland/package.json $out/

      runHook postInstall
    '';
  };

  package = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland";
    inherit version nativeBuildInputs;
    src = node-workspace.sourceWithoutTests [
      "packages/lowland/LICENSE"
      "packages/lowland/README.md"
      "packages/lowland/scripts/copy-patches.ts"
      "packages/lowland/src"
      "packages/lowland/tsconfig.json"
      "packages/lowland/wat.js"
      "scripts/pack-package.mjs"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;

    buildPhase = ''
      runHook preBuild

      cp ${linux}/vmlinux.wasm packages/lowland/vmlinux.wasm
      cp ${agent.initramfs} packages/lowland/agent.cpio
      pnpm --filter=lowland build

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out
      node scripts/pack-package.mjs packages/lowland --out $out/package.tgz
      tar -xzf $out/package.tgz --strip-components=1 -C $out

      runHook postInstall
    '';
  };
in
package
// {
  inherit agent machine;
  tests.agent = agent.tests;
}
