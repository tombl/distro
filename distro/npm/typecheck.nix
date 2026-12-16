{ node-workspace, pkgs }:

# Use the checkout command, including its build of lowland's JavaScript and
# declarations before checking the packages that import its public entry points.
pkgs.stdenvNoCC.mkDerivation {
  name = "typecheck";
  src = node-workspace.source [
    "apps/docs"
    "apps/site"
    "distro/package-sets/go/guest.test.ts"
    "distro/guest-agent/gen-abi-check.ts"
    "distro/packages/basic-init/tests/boot.test.ts"
    "distro/sdk/programs.test.ts"
    "distro/vm-test"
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
