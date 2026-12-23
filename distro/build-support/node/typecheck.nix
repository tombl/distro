{ node-workspace, pkgs }:

# Use the checkout command, including its build of lowland's JavaScript and
# declarations before checking the packages that import its public entry points.
pkgs.stdenvNoCC.mkDerivation {
  name = "typecheck";
  src = node-workspace.source [
    "apps/bridge-site"
    "apps/site"
    "distro/build-support/vm-test"
    "experiments/windows/serve.mjs"
    "packages"
    "scripts"
    "tsconfig.base.json"
    "tsconfig.node.json"
    "tsconfig.page.json"
    "tsconfig.spec.json"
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
    pnpm check
    runHook postBuild
  '';

  installPhase = "touch $out";
}
