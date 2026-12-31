# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  pkgs,
  lib,
  tools,
  platform,
}:

let
  mkRepository =
    {
      name,
      packages,
    }:
    let
      arch = platform.apkArch;
    in
    pkgs.runCommand "${name}-apk-repository"
      {
        nativeBuildInputs = [ tools ];
      }
      ''
        mkdir -p $out/${arch}
        ${lib.concatMapStringsSep "\n" (apkPackage: ''
          cp ${apkPackage}/${apkPackage.filename} "$out/${arch}/${apkPackage.filename}"
        '') packages}
        apk --allow-untrusted mkndx \
          --compression deflate:9 \
          --description ${lib.escapeShellArg name} \
          --output "$out/${arch}/Packages.adb" "$out/${arch}"/*.apk
      '';
in
{
  inherit mkRepository;
}
