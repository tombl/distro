# A signed package repository, inside the image so its tests need no network.
{ p, pkgs }:
let
  apk = p.callPackage ../../distro/build-support/apk { tools = p.apk-tools-host; };
  text =
    name: path: contents:
    pkgs.writeTextDir path contents // { inherit name; };
  guide =
    version:
    apk.mkPackage {
      name = "guide";
      inherit version;
      description = "Pocket guide to the shell";
      license = "MIT";
      depends = [ "guide-pictures" ];
      payload = text "guide" "usr/share/guide.txt" "Guide ${version}\n";
    };
  guide-pictures = apk.mkPackage {
    name = "guide-pictures";
    version = "1.0-r0";
    description = "Pictures for the pocket guide";
    license = "MIT";
    payload = text "guide-pictures" "usr/share/guide.svg" "<svg/>\n";
  };
  repository = apk.mkRepository {
    name = "windows";
    packages = {
      guide = guide "1.1-r0";
      inherit guide-pictures;
      inherit (p) jq;
      quotes = apk.mkPackage {
        name = "quotes";
        version = "2.0-r0";
        description = "Read a few good quotations";
        license = "MIT";
        depends = [ "quotes-data" ];
        payload = pkgs.runCommand "quotes" { } ''
          mkdir -p $out/usr/bin $out/usr/share/applications
          printf '%s\n' '#!/bin/sh' 'exec preview /usr/share/quotes.txt' > $out/usr/bin/quotes
          chmod +x $out/usr/bin/quotes
          printf '%s\n' '[Desktop Entry]' Type=Application Name=Quotes Exec=quotes \
            > $out/usr/share/applications/example.Quotes.desktop
        '';
      };
      quotes-data = apk.mkPackage {
        name = "quotes-data";
        version = "2.0-r0";
        description = "Quotations for quotes";
        license = "MIT";
        payload = text "quotes-data" "usr/share/quotes.txt" "Simplicity is prerequisite for reliability.\n";
      };
    };
  };
  # A disposable key signs the index, just as at publication. The key and the
  # index share one output, so they always match.
  signed =
    pkgs.runCommand "windows-signed-repository"
      {
        nativeBuildInputs = [
          p.apk-tools-host
          pkgs.openssl
        ];
      }
      ''
        mkdir -p $out/keys
        cp -r ${repository} $out/packages
        chmod -R u+w $out/packages
        openssl genrsa -out test.key 2048
        openssl pkey -in test.key -pubout -out $out/keys/windows-test.rsa.pub
        apk --allow-untrusted adbsign --sign-key test.key $out/packages/${repository.arch}/Packages.adb
      '';
in
{
  # One package starts out of date.
  installed = [
    (guide "1.0-r0")
    guide-pictures
  ];
  files = {
    "/etc/apk/keys/windows-test.rsa.pub" = "${signed}/keys/windows-test.rsa.pub";
    "/etc/apk/repositories" = pkgs.writeText "repositories" ''
      /srv/packages/${repository.arch}/Packages.adb
    '';
    "/srv/packages" = "${signed}/packages";
  };
}
