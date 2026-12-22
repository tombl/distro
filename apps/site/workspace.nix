# One APK for the default session. The live image and the ext4 installation
# resolve the same dependencies, including the documentation on the disk.
{
  pkgs,
  node-workspace,
  sourceVersion,
}:
pkgs.stdenvNoCC.mkDerivation {
  pname = "lowland-workspace";
  version = "0.${sourceVersion}";
  src = node-workspace.source [
    "docs"
    "scripts/guest-docs.ts"
    "scripts/guest-docs-check.ts"
    "packages/lowland/src"
  ];
  dontPatchShebangs = true;
  pnpmDeps = node-workspace.deps;
  nativeBuildInputs = [
    pkgs.nodejs_26
    pkgs.pnpmConfigHook
    node-workspace.pnpm
  ];
  buildPhase = ''
    docs="$out/usr/share/doc/lowland"
    mkdir -p "$docs"
    cp -r docs/. "$docs/"
    chmod -R u+w "$docs"
    node scripts/guest-docs.ts "$docs"
    node scripts/guest-docs-check.ts "$docs"
  '';
  installPhase = ''
    install -Dm755 ${./session} "$out/etc/session"
    install -Dm644 ${./profile} "$out/etc/profile"
  '';
  passthru.apk.depends = [
    "workspace"
    "open"
    "edit"
    "preview"
    "files"
    "processes"
    "packages"
    "pick"
    "plot"
  ];
}
