{
  bytes,
  callPackage,
  kernel,
  linux-guest,
  node-workspace,
  pkgs,
}:

let
  rootfs = callPackage ./rootfs.nix { };
  # A writable copy of the same system for the tests.
  ext4Root = callPackage ./rootfs.nix {
    format = "ext4";
    size = "64M";
  };
  builderImage = callPackage ./builder.nix { };
  # The directory layout test/assets.ts consumes, via LOWLAND_IMAGE_TEST_ASSETS
  # or by building this attribute itself.
  test-assets = pkgs.linkFarm "lowland-image-test-assets" {
    "rootfs.ext4" = ext4Root;
  };

  # The workspace with every native artifact @lowland/image and its tests load
  # package-relative.
  materialize = ''
    cp ${kernel}/vmlinux.wasm packages/kernel/vmlinux.wasm
    cp -rT ${kernel}/dist packages/kernel/dist
    cp -rT ${bytes}/dist packages/bytes/dist
    cp ${linux-guest}/agent.img packages/linux-guest/agent.img
    cp -rT ${linux-guest}/dist packages/linux-guest/dist
    cp ${rootfs} packages/image/rootfs.erofs
    cp ${builderImage} packages/image/builder.erofs
  '';

  package = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland-image";
    inherit ((builtins.fromJSON (builtins.readFile ./package.json))) version;
    src = ../..;
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = [
      pkgs.nodejs_26
      pkgs.pnpmConfigHook
      node-workspace.pnpm
    ];

    buildPhase = ''
      runHook preBuild

      ${materialize}
      pnpm --filter=@lowland/image check
      pnpm --filter=@lowland/image build

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out
      node scripts/pack-package.mjs packages/image --out $out/package.tgz
      tar -xzf $out/package.tgz --strip-components=1 -C $out

      runHook postInstall
    '';
  };

  integration = pkgs.stdenvNoCC.mkDerivation {
    pname = "lowland-image-integration-test";
    version = "0.0.0";
    passthru.ci.heavy = true;
    src = ../..;
    env.CI = "true";
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = [
      pkgs.nodejs_26
      pkgs.pnpmConfigHook
      node-workspace.pnpm
    ];

    buildPhase = ''
      runHook preBuild

      ${materialize}
      LOWLAND_IMAGE_TEST_ASSETS=${test-assets} \
        timeout --kill-after=5 600 pnpm --filter=@lowland/image test

      runHook postBuild
    '';

    installPhase = ''
      mkdir $out
    '';
  };
in
package
// {
  inherit builderImage rootfs;
  tests.tests = {
    assets = test-assets;
    inherit integration;
  };
}
