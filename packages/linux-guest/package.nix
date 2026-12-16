{
  bytes,
  busybox,
  callPackage,
  pkgs,
  kernel,
  node-workspace,
  stdenv,
  vm-test,
}:

let
  # The guest half of the protocol, built for the guest and booted from its
  # own disk.
  agent = callPackage ./agent/package.nix { };
  agentDisk = callPackage ./agent-disk.nix { inherit agent; };
  rootfs = callPackage ./rootfs.nix { };
  ext4Root = callPackage ./rootfs.nix {
    format = "ext4";
    size = "64M";
  };
  wrongRoot = callPackage ./rootfs.nix {
    label = "WRONG_ROOT";
  };

  test-program =
    name: source:
    stdenv.mkDerivation {
      pname = "linux-guest-${name}";
      version = "0.0.0";
      dontUnpack = true;
      buildPhase = ''
        $CC -Wall -Wextra -Werror -Wno-error=unused-command-line-argument \
          -Wl,--fatal-warnings -o ${name} ${source}
      '';
      installPhase = ''
        mkdir -p $out/bin
        cp ${name} $out/bin/
      '';
    };
  network-test = test-program "network-test" ./tests/fixtures/network-test.c;
  user-trap = test-program "user-trap" ./tests/fixtures/user-trap.c;
  getdents-inode = test-program "getdents-inode" ./tests/fixtures/getdents-inode.c;

  lifecycle-rootfs = vm-test.installedDisk {
    name = "linux-guest-lifecycle";
    init = ./tests/fixtures/lifecycle-init.sh;
    contents = [ busybox ];
  };

  # The directory layout tests/assets.ts consumes, via LINUX_GUEST_TEST_ASSETS
  # or by building this attribute itself.
  test-assets = pkgs.linkFarm "linux-guest-test-assets" {
    "agent.img" = agentDisk;
    "rootfs.ext4" = ext4Root;
    "boot-initramfs.cpio" = vm-test.bootInitramfs;
    "lifecycle-rootfs.erofs" = lifecycle-rootfs;
    "rootfs.erofs" = rootfs;
    "wrong-root.erofs" = wrongRoot;
    "network-test" = "${network-test}/bin/network-test";
    "user-trap" = "${user-trap}/bin/user-trap";
    "getdents-inode" = "${getdents-inode}/bin/getdents-inode";
  };

  package = pkgs.stdenvNoCC.mkDerivation {
    pname = "linux-guest";
    inherit ((builtins.fromJSON (builtins.readFile ./package.json)))
      version
      ;
    src = node-workspace.source [
      "packages/bytes"
      "packages/kernel"
      "packages/linux-guest"
      "scripts/pack-package.mjs"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = [
      pkgs.nodejs
      pkgs.pnpmConfigHook
      node-workspace.pnpm
    ];

    buildPhase = ''
      runHook preBuild

      cp ${kernel}/vmlinux.wasm packages/kernel/vmlinux.wasm
      cp -rT ${kernel}/dist packages/kernel/dist
      cp -rT ${bytes}/dist packages/bytes/dist
      cp ${agentDisk} packages/linux-guest/agent.img
      pnpm --filter=@lowland/guest check
      pnpm --filter=@lowland/guest build

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out
      node scripts/pack-package.mjs packages/linux-guest --out $out/package.tgz
      tar -xzf $out/package.tgz --strip-components=1 -C $out

      runHook postInstall
    '';
  };

  integration = pkgs.stdenvNoCC.mkDerivation {
    pname = "linux-guest-integration-test";
    version = "0.0.0";
    passthru.ci.heavy = true;
    src = node-workspace.source [
      "packages/bytes"
      "packages/kernel"
      "packages/linux-guest"
      "scripts/pack-package.mjs"
      "tsconfig.base.json"
    ];
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = [
      pkgs.nodejs
      pkgs.pnpmConfigHook
      node-workspace.pnpm
    ];

    buildPhase = ''
      runHook preBuild

      cp ${kernel}/vmlinux.wasm packages/kernel/vmlinux.wasm
      cp -r ${kernel}/dist packages/kernel/dist
      cp -r ${bytes}/dist packages/bytes/dist
      cp ${agentDisk} packages/linux-guest/agent.img
      pnpm --filter=@lowland/guest-tests check

      LINUX_GUEST_TEST_ASSETS=${test-assets} \
        timeout --kill-after=5 300 pnpm --filter=@lowland/guest-tests test

      runHook postBuild
    '';

    installPhase = ''
      mkdir $out
    '';
  };
in
package
// {
  inherit agent agentDisk;
  testAssets = test-assets;
  tests = {
    tests = {
      assets = test-assets;
      inherit integration;
    };
    agent = agent.tests;
  };
}
