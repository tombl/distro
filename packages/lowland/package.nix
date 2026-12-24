{
  node-workspace,
  pkgs,
}:

let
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

  # The compiled package. Tests are left to the checks, so a change to them
  # rebuilds nothing that depends on the JavaScript.
  dist = workspaceBuild {
    pname = "lowland-dist";
    paths = [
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
  };
in
dist
// {
  inherit dist;
  inherit tests;
}
