# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  pkgs,
  lib,
  tools,
  platform,
  checkStoreReferences,
}:

let
  licenseName =
    license:
    if builtins.isString license then
      license
    else if builtins.isAttrs license then
      license.spdxId or license.shortName or license.fullName or "unknown"
    else
      "unknown";

  normalizeLicense =
    license:
    if builtins.isList license then
      lib.concatStringsSep " OR " (map licenseName license)
    else
      licenseName license;

  mkPackage =
    {
      payload,
      name,
      version ? "0-r0",
      description ? name,
      license ? "unknown",
      origin ? name,
      arch ? platform.apkArch,
      depends ? [ ],
    }:
    let
      filename = "${name}-${version}.apk";
      info = {
        inherit
          arch
          description
          license
          name
          origin
          version
          ;
      }
      // lib.optionalAttrs (depends != [ ]) {
        depends = lib.concatStringsSep " " depends;
      };
      infoArgs = lib.concatMapStringsSep " " (
        field: "--info ${lib.escapeShellArg "${field}:${info.${field}}"}"
      ) (builtins.attrNames info);
    in
    pkgs.runCommand "apk-${name}-${version}"
      {
        nativeBuildInputs = [
          checkStoreReferences
          pkgs.fakeroot
          tools
        ];
        passthru = {
          inherit
            depends
            filename
            name
            version
            ;
        };
      }
      ''
        mkdir -p $out root
        cp -a --no-preserve=ownership ${payload}/. root/
        chmod -R u+w root

        # Payload derivations have already completed the standard environment's
        # strip and fixup phases. APK conversion must not rewrite their bytes:
        # any remaining store path means the producing package still assumes
        # that its Nix installation prefix exists at runtime. Reject both file
        # contents and symlink targets before mkpkg hides them in the archive.
        apk-check-store-references root

        # apk mkpkg builds the archive from on-disk ownership, so the payload
        # must look root-owned. fakeroot records the chown so the archive
        # entries carry root ownership without real privileges.
        fakeroot -- sh -c 'chown -R 0:0 root; exec "$@"' -- apk mkpkg \
          --compression deflate:9 \
          --files root \
          ${infoArgs} \
          --output "$out/${filename}"
      '';

  # The derivation-to-package conversion: an ordinary guest derivation becomes
  # an APK. Metadata is optional and lives on the derivation's passthru.apk;
  # name and version fall back to the derivation's own (cross-build names carry
  # a -static-<triple> suffix, so pname/version are used directly). wasm
  # binaries are statically linked, so dependencies are only the declared ones.
  mkPackageFrom =
    drv:
    let
      meta = drv.passthru.apk or { };
      parsed = lib.parseDrvName drv.name;
      version = drv.version or parsed.version;
    in
    assert lib.assertMsg (lib.isDerivation drv) "apk.mkPackageFrom expects a derivation";
    mkPackage {
      payload = drv;
      name = meta.name or drv.pname or parsed.name;
      version = meta.version or (if version == "" then "0-r0" else "${version}-r0");
      description = meta.description or drv.meta.description or drv.pname or parsed.name;
      license = meta.license or (normalizeLicense (drv.meta.license or null));
      origin = meta.origin or meta.name or drv.pname or parsed.name;
      depends = meta.depends or [ ];
    };
in
{
  inherit mkPackageFrom;
}
