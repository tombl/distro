{
  callPackage,
  linux,
  node-workspace,
  pkgs,
  test-assets,
}:

let
  # The guest half of the protocol, built for the guest and booted from its
  # own disk.
  agent = callPackage ./agent/package.nix { };
  agentDisk = callPackage ./agent-disk.nix { inherit agent; };
  # The system image that rootImage() attaches.
  rootImage = callPackage ./rootfs.nix { };
  rootfs = callPackage ./test-rootfs.nix { };
  ext4Root = callPackage ./test-rootfs.nix {
    format = "ext4";
    size = "64M";
  };
  wrongRoot = callPackage ./test-rootfs.nix {
    label = "WRONG_ROOT";
  };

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
      cp ${agentDisk} packages/lowland/agent.img
      cp ${rootImage} packages/lowland/rootfs.erofs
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

  integration = node-workspace.mkTest {
    name = "lowland-integration-test";
    paths = [
      "packages/lowland"
      "scripts/lint-rules.ts"
    ];
    built = { };
    nativeBuildInputs = [
      # A test holds a file lease, which Node cannot take.
      pkgs.python3
      pkgs.wasm-tools
    ];
    assets = test-assets.select [
      "agent.img"
      "boot.cpio"
      "getdents-inode"
      "lifecycle.erofs"
      "network-test"
      "rootfs.erofs"
      "rootfs.ext4"
      "user-trap"
      "wrong-root.erofs"
    ];
    command = ''
      cp ${linux}/vmlinux.wasm packages/lowland/vmlinux.wasm
      cp ${agentDisk} packages/lowland/agent.img
      cp ${rootImage} packages/lowland/rootfs.erofs
      pnpm --filter=lowland check
      timeout --kill-after=5 300 pnpm --filter=lowland test
    '';
  };
in
package
// {
  inherit machine;
  # The images also serve as test assets; see
  # distro/build-support/node/test-assets.nix.
  inherit
    agent
    agentDisk
    ext4Root
    rootImage
    rootfs
    wrongRoot
    ;
  tests = {
    tests.integration = integration;
    agent = agent.tests;
  };
}
