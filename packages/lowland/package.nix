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
      path = agentInitramfs;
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

  # The tests' type check and the unit tests that boot nothing.
  unit = workspaceBuild {
    pname = "lowland-unit-test";
    nativeBuildInputs = [
      pkgs.wasm-tools
    ];
    paths = [
      "packages/lowland/src"
      "packages/lowland/test"
      "packages/lowland/tsconfig.json"
      "scripts/test-assets.ts"
    ];
    buildPhase = ''
      runHook preBuild

      cd packages/lowland
      pnpm exec tsc -p test
      pnpm run test:unit

      runHook postBuild
    '';
    installPhase = "touch $out";
  };

  tests = {
    inherit unit;

    guest.integration = node-workspace.mkTest {
      name = "lowland-guest-integration-test";
      paths = [
        "packages/lowland/src/browser"
        "packages/lowland/src/bytes"
        "packages/lowland/src/devices"
        "packages/lowland/src/guest"
        "packages/lowland/src/internal"
        "packages/lowland/src/machine"
        "packages/lowland/src/network"
        "packages/lowland/src/node"
        "packages/lowland/src/virtio"
        "packages/lowland/test/guest"
      ];
      built.assets = [
        assets.kernel
        assets.agent
      ];
      assets = test-assets.select [
        "bash"
        "boot.cpio"
        "clone-released-memory"
        "cpu-time"
        "exec-creds"
        "exec-rewrite"
        "getdents-inode"
        "lifecycle.erofs"
        "memory-zero"
        "network-test"
        "rootfs.erofs"
        "rootfs.ext4"
        "secureexec"
        "spawn-exit"
        "user-trap"
      ];
      command = ''
        timeout --kill-after=5 900 pnpm --filter=lowland test:guest
      '';
    };
  };
in
dist
// {
  inherit
    agent
    agentInitramfs
    assets
    dist
    machine
    ;
  # Root images for the guest tests; see
  # distro/build-support/node/test-assets.nix.
  testImages = {
    rootfs = callPackage ./test-rootfs.nix { };
    ext4Root = callPackage ./test-rootfs.nix {
      format = "ext4";
      size = "64M";
    };
  };
  tests = tests // {
    agent = agent.tests;
  };
}
