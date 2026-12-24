{
  callPackage,
  linux,
  node-workspace,
  pkgs,
  test-assets,
}:

let
  # The guest half of the protocol, built for the guest, and the initramfs
  # that boots it as PID 1.
  agent = callPackage ./agent/package.nix { };
  agentInitramfs = callPackage ./agent.nix { inherit agent; };
  rootfs = callPackage ./test-rootfs.nix { };
  ext4Root = callPackage ./test-rootfs.nix {
    format = "ext4";
    size = "64M";
  };

  inherit ((builtins.fromJSON (builtins.readFile ./package.json))) version;
  nativeBuildInputs = [
    pkgs.nodejs_26
    pkgs.pnpmConfigHook
    node-workspace.pnpm
  ];

  # The machine and its devices alone, compiled without Node's types and
  # tested. vm-test boots kernels through it, so those checks rerun only when
  # the machine or the kernel changes, not the rest of the package.
  machine = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland-machine";
    inherit version;
    src = node-workspace.source [
      "packages/lowland/scripts"
      "packages/lowland/src/bytes"
      "packages/lowland/src/devices"
      "packages/lowland/src/internal"
      "packages/lowland/src/machine"
      # The switch, which the network device's tests use.
      "packages/lowland/src/network/ethernet.ts"
      "packages/lowland/src/virtio"
      "packages/lowland/test/machine"
      "packages/lowland/test/tsconfig.json"
      "packages/lowland/tsconfig.json"
      "packages/lowland/tsconfig.web.json"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = nativeBuildInputs ++ [ pkgs.wasm-tools ];

    buildPhase = ''
      runHook preBuild

      cp ${linux}/vmlinux.wasm packages/lowland/vmlinux.wasm
      pnpm --filter=lowland check
      pnpm --filter=lowland test:machine
      pnpm --filter=lowland build

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out
      cp -r packages/lowland/dist $out/dist
      cp packages/lowland/vmlinux.wasm packages/lowland/package.json $out/

      runHook postInstall
    '';
  };

  package = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland";
    inherit version nativeBuildInputs;
    src = node-workspace.source [
      "packages/lowland/LICENSE"
      "packages/lowland/README.md"
      "packages/lowland/scripts"
      "packages/lowland/src"
      "packages/lowland/tsconfig.json"
      "scripts/pack-package.mjs"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;

    buildPhase = ''
      runHook preBuild

      cp ${linux}/vmlinux.wasm packages/lowland/vmlinux.wasm
      cp ${agentInitramfs} packages/lowland/agent.cpio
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

  # The type check, and the tests that boot nothing.
  unit =
    (node-workspace.mkTest {
      name = "lowland-unit-test";
      paths = [ "packages/lowland" ];
      built = { };
      assets = test-assets.select [ ];
      nativeBuildInputs = [ pkgs.wasm-tools ];
      command = ''
        pnpm --filter=lowland check
        pnpm --filter=lowland test:unit
      '';
    }).overrideAttrs
      { passthru.ci.heavy = false; };

  integration = node-workspace.mkTest {
    name = "lowland-integration-test";
    paths = [ "packages/lowland" ];
    built = { };
    assets = test-assets.select [
      "boot.cpio"
      "getdents-inode"
      "lifecycle.erofs"
      "network-test"
      "rootfs.erofs"
      "rootfs.ext4"
      "secureexec"
      "user-trap"
    ];
    command = ''
      cp ${linux}/vmlinux.wasm packages/lowland/vmlinux.wasm
      cp ${agentInitramfs} packages/lowland/agent.cpio
      timeout --kill-after=5 900 pnpm --filter=lowland test:guest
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
    agentInitramfs
    ext4Root
    rootfs
    ;
  tests = {
    inherit unit;
    tests.integration = integration;
    agent = agent.tests;
  };
}
