# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  pkgs,
  lib,
  tools,
  platform,
  package,
}:

let
  # Content-addressed package file names. Published APKs are written once and
  # served as immutable; only Packages.adb changes between releases, and it
  # carries this spec so apk derives each package's URL from the index.
  pkgnameSpec = "\${name}-\${version}.\${hash:16}.apk";

  mkRepository =
    {
      name,
      packages,
      arch ? platform.apkArch,
      description ? name,
    }:
    let
      packageList = lib.concatLists (
        lib.mapAttrsToList (
          key: value:
          if builtins.isAttrs value && (value.isApk or false) then
            [ value ]
          else if lib.isDerivation value then
            [ (package.mkPackageFrom value) ]
          else
            throw "repository member ${key} is not a derivation or APK package"
        ) packages
      );
      sortedPackages = builtins.sort (
        left: right: "${left.name}-${left.version}" < "${right.name}-${right.version}"
      ) packageList;
      identities = map (
        apkPackage: "${apkPackage.arch}/${apkPackage.name}-${apkPackage.version}"
      ) sortedPackages;
      duplicateIdentities = builtins.filter (
        identity: lib.count (candidate: candidate == identity) identities > 1
      ) (lib.unique identities);
    in
    assert lib.assertMsg (packageList != [ ]) "APK repository ${name} contains no packages";
    assert lib.assertMsg (duplicateIdentities == [ ])
      "APK repository ${name} contains duplicate packages: ${lib.concatStringsSep ", " duplicateIdentities}";
    pkgs.runCommand "${name}-apk-repository"
      {
        nativeBuildInputs = [ tools ];
        passthru = {
          isApkRepository = true;
          inherit arch name pkgnameSpec;
          packageSet = packages;
          packages = sortedPackages;
        };
      }
      ''
        mkdir -p staging $out/${arch}
        ${lib.concatMapStringsSep "\n" (apkPackage: ''
          cp ${apkPackage}/${apkPackage.filename} staging/${apkPackage.filename}
        '') sortedPackages}
        # Build the index once, then let apk resolve the URLs it records.
        # mkndx warns that the unhashed staging names differ from the spec.
        apk --allow-untrusted mkndx \
          --compression deflate:9 \
          --description ${lib.escapeShellArg description} \
          --pkgname-spec ${lib.escapeShellArg pkgnameSpec} \
          --output "$out/${arch}/Packages.adb" staging/*.apk
        apk --allow-untrusted --no-network --arch ${lib.escapeShellArg arch} \
          --repository "$out/${arch}/Packages.adb" \
          fetch --from none --simulate --url --all-matches '*' \
          | while IFS= read -r url; do
            name=''${url##*/}
            mv "staging/''${name%.*.apk}.apk" "$out/${arch}/$name"
          done
        # A missing entry would leave an APK behind.
        rmdir staging
      '';
in
{
  inherit mkRepository;
}
