# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  busybox,
  lib,
  mkImage,
  pkgs,
}:

let
  # Payload-only packages: APK conversion needs nothing but an FHS tree.
  toy =
    name: apk:
    pkgs.runCommand name { passthru.apk = apk; } ''
      mkdir -p $out/share/mkimage-check
      echo ${name} > $out/share/mkimage-check/${name}
    '';

  provider = toy "mkimage-check-provider" { };
  consumer = toy "mkimage-check-consumer" { depends = [ "busybox" ]; };

  resolver = mkImage {
    name = "mkimage-check-resolver";
    packages = [
      consumer
      provider
      # Listing the same package twice is harmless.
      provider
    ];
  };

  # Same name and version, different payloads.
  duplicate = toy "mkimage-check-duplicate" { };
  impostor = pkgs.runCommand "mkimage-check-duplicate" { } ''
    mkdir -p $out/share/mkimage-check
    echo impostor > $out/share/mkimage-check/impostor
  '';
  fails =
    packages:
    !(builtins.tryEval
      (mkImage {
        name = "mkimage-check-failure";
        inherit packages;
      }).drvPath
    ).success;

  keys = pkgs.linkFarm "keys" {
    "site.pub" = pkgs.writeText "site.pub" "example public key\n";
  };
  files = {
    "/etc/site.pub" = "${keys}/site.pub";
    "/etc/secret" = {
      source = pkgs.writeText "secret" "secret\n";
      mode = "0600";
    };
    "/bin/setuid" = {
      source = pkgs.writeScript "setuid" "#!/bin/sh\n";
      mode = "4755";
    };
    "/private" = {
      source = pkgs.runCommand "private" { } ''
        mkdir $out
        touch $out/file
      '';
      mode = "0700";
    };
    "/etc/plain" = pkgs.writeText "plain" "plain\n";
    # Directories onto ones apk created merge into them.
    "/etc" = pkgs.runCommand "merged-etc" { } ''
      mkdir $out
      echo merged > $out/merged
    '';
    "/usr" = {
      source = pkgs.runCommand "merged-usr" { } ''
        mkdir -p $out/bin
        printf '#!/bin/sh\n' > $out/bin/tool
        chmod +x $out/bin/tool
      '';
      mode = "0750";
    };
  };
  # Modes `stat -c %a` reports for each path, /tmp from the FHS layer.
  expected = {
    "/etc/secret" = "600";
    "/bin/setuid" = "4755";
    "/private" = "700";
    "/private/file" = "644";
    "/etc/plain" = "644";
    "/etc/site.pub" = "644";
    "/tmp" = "1777";
    # A merge lands beside the existing contents rather than nested under the
    # store name, and only a requested mode changes the directory.
    "/etc" = "755";
    "/etc/merged" = "644";
    "/etc/apk/world" = "644";
    "/usr" = "750";
    "/usr/bin" = "755";
    "/usr/bin/tool" = "755";
  };
  paths = builtins.attrNames expected;
  ext4 = mkImage {
    name = "image-modes";
    packages = [ busybox ];
    inherit files;
  };
in
assert lib.assertMsg (
  fails [
    duplicate
    impostor
  ]
  && fails [
    impostor
    duplicate
  ]
) "mkImage accepted two different packages named mkimage-check-duplicate";
{
  resolver =
    pkgs.runCommand "image-resolver-check"
      {
        nativeBuildInputs = [ pkgs.e2fsprogs ];
      }
      ''
        # Dependencies are absent, so they go when nothing needs them.
        printf '%s\n' mkimage-check-consumer mkimage-check-provider |
          diff - <(debugfs -R "cat /etc/apk/world" ${resolver} 2>/dev/null)
        touch $out
      '';
  modes =
    pkgs.runCommand "image-modes-check"
      {
        nativeBuildInputs = [
          pkgs.e2fsprogs
        ];
      }
      ''
        check() {
          if [ "$3" != "$2" ]; then
            echo "$1: mode $3, expected $2" >&2
            exit 1
          fi
        }
        ${lib.concatMapStrings (path: ''
          check "ext4 ${path}" ${expected.${path}} \
            "$(debugfs -R "stat ${path}" ${ext4} 2>/dev/null | sed -n 's/.*Mode: *0*\([0-7]*\).*/\1/p')"
        '') paths}
        test "$(debugfs -R 'cat /etc/site.pub' ${ext4} 2>/dev/null)" = "example public key"
        touch $out
      '';
}
