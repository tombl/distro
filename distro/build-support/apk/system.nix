# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  lib,
  tools,
  platform,
}:

let
  normalizeSource =
    source:
    if builtins.typeOf source == "path" then
      builtins.path {
        path = source;
        name = builtins.baseNameOf source;
      }
    else
      source;

  normalizeFile =
    value:
    if builtins.isAttrs value && value ? source then
      {
        source = normalizeSource value.source;
        mode = value.mode or null;
      }
    else
      {
        source = normalizeSource value;
        mode = null;
      };

  validPath =
    path:
    lib.hasPrefix "/" path
    && path != "/"
    && lib.all (component: component != "" && component != "." && component != "..") (
      builtins.tail (lib.splitString "/" path)
    );

  mkSystem =
    {
      repository,
      packages,
      files ? { },
    }:
    let
      packageArgs = lib.concatMapStringsSep " " (
        apkPackage: lib.escapeShellArg "${apkPackage.name}=${apkPackage.version}"
      ) packages;
      paths = builtins.attrNames files;
      invalidPaths = builtins.filter (path: !validPath path) paths;
      normalizedFiles = builtins.mapAttrs (_path: normalizeFile) files;
      invalidModes = builtins.filter (
        path:
        let
          mode = normalizedFiles.${path}.mode;
        in
        mode != null && (!builtins.isString mode || builtins.match "0?[0-7]{3,4}" mode == null)
      ) (builtins.attrNames normalizedFiles);
    in
    assert lib.assertMsg (
      invalidPaths == [ ]
    ) "APK system paths must be absolute and normalized: ${lib.concatStringsSep ", " invalidPaths}";
    assert lib.assertMsg (
      invalidModes == [ ]
    ) "APK system file modes must be octal strings: ${lib.concatStringsSep ", " invalidModes}";
    # The result is not a derivation but the shell that installs the system
    # into "$root". mkImage runs it in the same fakeroot session that encodes
    # the image: a store path would normalise every mode to 0444 or 0555, so
    # a requested mode such as 0600 or 4755 only survives if install and
    # encode share one build.
    {
      nativeBuildInputs = [ tools ];
      install = ''
        mkdir -p "$root"
        # Build-time repositories are unsigned: signing happens only at
        # publication, outside Nix, so the key never enters the store.
        apk \
          --root "$root" \
          --arch ${platform.apkArch} \
          --allow-untrusted \
          --repository "${repository}/${platform.apkArch}/Packages.adb" \
          add --initdb ${packageArgs}

        # apk records the build command, including the temporary Nix repository
        # paths and a wall-clock timestamp. The log has no runtime purpose and
        # would otherwise make filesystem images impure and non-relocatable.
        rm "$root/var/log/apk.log"

        # apk records the versions asked for above. Left there, they would pin
        # the packages, so that a booted guest could never upgrade them.
        sed -i 's/=.*//' "$root/etc/apk/world"

        # Product configuration is layered on the installed packages after the
        # install; image encoding applies root ownership to the whole tree.
        # Sources come from the store without write permission, so copied
        # entries gain owner write: 0644, or 0755 when executable. A source can
        # be a symlink through a Nix profile or link farm, so -H follows it;
        # symlinks inside a directory belong to the guest.
        place() {
          mkdir -p "$(dirname "$2")"
          cp -aHT --remove-destination "$1" "$2"
          chmod -R u+w "$2"
        }
        ${lib.concatMapStringsSep "\n" (path: ''
          destination="$root"/${lib.escapeShellArg (lib.removePrefix "/" path)}
          place ${lib.escapeShellArg (toString normalizedFiles.${path}.source)} "$destination"
          ${lib.optionalString (normalizedFiles.${path}.mode != null) ''
            chmod ${lib.escapeShellArg normalizedFiles.${path}.mode} "$destination"
          ''}
        '') (builtins.attrNames normalizedFiles)}
      '';
    };
in
{
  inherit mkSystem;
}
