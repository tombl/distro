# mkImage's own checks, run on the build host. Dependency resolution is
# checked at evaluation time; the resolver image is then built so host apk
# confirms it accepts the resolved closure. The modes check inspects encoded
# images.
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

  provider = toy "mkimage-check-provider" { provides = [ "mkimage-check-virtual=1.0" ]; };
  consumer = toy "mkimage-check-consumer" {
    depends = [
      "mkimage-check-virtual>=1.0"
      "!mkimage-check-absent"
      "busybox"
    ];
  };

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

  installed = map (package: package.name) resolver.packages;
  keys = pkgs.linkFarm "keys" {
    "site.pub" = pkgs.writeText "site.pub" "example public key\n";
  };
  # Files that are stored uncompressed although their ends compress a little,
  # and that nearly fill a block.
  tails = pkgs.runCommand "tails" { } ''
    mkdir $out
    for size in 4066 4080 4091; do
      LC_ALL=C awk -v size=$size 'BEGIN {
        srand(size)
        for (i = 64; i < size; i++) printf "%c", 1 + int(rand() * 255)
      }' >$out/$size
      truncate -s $size $out/$size
    done
  '';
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
    "/etc/tails" = tails;
    # Directories onto ones apk created merge into them.
    "/etc" = pkgs.runCommand "merged-etc" { } ''
      mkdir $out
      echo merged > $out/merged
      ln -s merged $out/alias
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
  image =
    format:
    mkImage {
      name = "image-modes";
      packages = [ busybox ];
      inherit files format;
      links."/etc/current" = "site.pub";
      size = "16M";
    };
  erofs = image "erofs";
  ext4 = image "ext4";
  filesOnly = mkImage {
    name = "image-files-only";
    files."/data/message" = pkgs.writeText "message" "offline";
    links."/data/current" = "message";
  };
in
assert lib.assertMsg (fails [ ]) "mkImage accepted an empty image";
assert lib.assertMsg (filesOnly.packages == [ ]) "mkImage added packages to a files-only image";
# A virtual dependency is satisfied by its requested provider, a `!` conflict
# installs nothing, and busybox still comes from the scope.
assert lib.assertMsg (
  installed == [
    "busybox"
    "mkimage-check-consumer"
    "mkimage-check-provider"
  ]
) "mkImage resolved ${builtins.toJSON installed}";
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
assert lib.assertMsg (fails [
  consumer
]) "mkImage resolved a virtual dependency without its provider";
{
  inherit resolver;
  modes =
    pkgs.runCommand "image-modes-check"
      {
        nativeBuildInputs = [
          pkgs.e2fsprogs
          pkgs.erofs-utils
          pkgs.fakeroot
        ];
      }
      ''
        check() {
          if [ "$3" != "$2" ]; then
            echo "$1: mode $3, expected $2" >&2
            exit 1
          fi
        }
        # The sandbox refuses real setuid bits, so the EROFS image is extracted
        # under fakeroot, which keeps the image's modes in its own records.
        # debugfs's rdump drops setuid bits, so ext4 modes are read in place.
        erofs=$(fakeroot sh -c '
          umask 0
          fsck.erofs --extract=erofs ${erofs} >&2
          ${lib.concatMapStrings (path: ''
            stat -c %a erofs${path}
          '') paths}
        ')
        ${lib.concatImapStrings (index: path: ''
          check "erofs ${path}" ${expected.${path}} "$(echo "$erofs" | sed -n ${toString index}p)"
          check "ext4 ${path}" ${expected.${path}} \
            "$(debugfs -R "stat ${path}" ${ext4} 2>/dev/null | sed -n 's/.*Mode: *0*\([0-7]*\).*/\1/p')"
        '') paths}
        # Resolve a symlink supplied as a source, but keep links inside a
        # directory and those requested in the image's links attribute.
        test "$(cat erofs/etc/site.pub)" = "example public key"
        diff -r ${tails} erofs/etc/tails
        test "$(debugfs -R 'cat /etc/site.pub' ${ext4} 2>/dev/null)" = "example public key"
        test "$(readlink erofs/etc/alias)" = merged
        test "$(readlink erofs/etc/current)" = site.pub
        # A version here would keep apk from ever upgrading the package.
        test "$(cat erofs/etc/apk/world)" = busybox
        fsck.erofs --extract=files-only ${filesOnly}
        test "$(cat files-only/data/current)" = offline
        test ! -e files-only/etc/apk
        test ! -e files-only/lib/apk
        touch $out
      '';
}
